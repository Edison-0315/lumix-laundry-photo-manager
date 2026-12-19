"""Review API mixin; all state and workers belong to Bridge."""
from copy import deepcopy
import logging
import threading
import re
from .api import api
from . import source_reviews
from .services import culling


class ReviewBridge:
    @api
    def review_state(self, scan_id=None):
        return source_reviews.ensure_restore(self, scan_id) if scan_id else culling.state(self._library())

    @api
    def rate_photos(self, photo_ids, rating, scan_id=None):
        with self._review_condition:
            if self._review_closing:
                raise ValueError('窗口正在关闭，评分未保存')
            self._review_active += 1
        try:
            return source_reviews.rate(self, photo_ids, rating, scan_id) if scan_id else culling.rate(self._library(), photo_ids, rating)
        finally:
            with self._review_condition:
                self._review_active -= 1
                self._review_condition.notify_all()

    def _confirm_review_close(self):
        """Called only on the close worker. Include JS queued/error edits, not just APIs."""
        with self._review_condition:
            count = self._review_active
        result = []; ready = threading.Event()
        def read():
            try:
                result.append(self._window.evaluate_js(
                    '({ratings:window.__pianjiUnsavedRatings?.() ?? null, picks:window.__pianjiPickSnapshot?.() ?? null})'))
            except Exception:
                logging.exception('Review close state unavailable')
            finally: ready.set()
        # WebView2 may stop responding. Keep the native close decision bounded even then.
        threading.Thread(target=read,name='review-close-state',daemon=True).start()
        complete = ready.wait(3)
        reported = result[0] if result else None
        if isinstance(reported, dict):
            picks = reported.get('picks')
            reported = reported.get('ratings')
            if picks and not self.save_pick_session(*picks)['ok']:
                if not self._window.create_confirmation_dialog(
                    '选片进度未保存', '无法保存最新的选片篮。请检查来源是否可读。仍要关闭吗？'):
                    return False
        uncertain = not complete or not result
        if isinstance(reported, int) and not isinstance(reported, bool) and reported >= 0:
            count = max(count, reported)
        elif reported is not None or count:
            uncertain = True
        message = (f'还有 {count} 张评分未保存（包括排队或失败项）。' if not uncertain else
                   f'无法核实全部排队评分，当前至少 {count} 个评分请求仍在处理。')
        if (count or uncertain) and not self._window.create_confirmation_dialog(
            '评分尚未保存', message + '仍要关闭？已开始的保存会等待完成，其余未保存评分可能丢失。'):
            return False
        with self._review_condition:
            self._review_closing = True
        return True

    @api
    def suggest_stacks(self, scan_id=None, activity_id=None):
        if scan_id:
            source_reviews.groups(self, scan_id)
            return self._submit('建议连拍候选组', lambda c,p: source_reviews.suggest(self, scan_id, c,p))
        library = self._library()
        return self._submit('建议连拍候选组', lambda c,p: culling.suggest_library(library, activity_id, c,p))

    @api
    def edit_stack(self, action, photo_ids, stack_id=None, cover_id=None, scan_id=None):
        if scan_id:
            return source_reviews.edit(self, action, photo_ids, stack_id, cover_id, scan_id)
        return culling.edit_library(self._library(), action, photo_ids, stack_id, cover_id)

    @api
    def save_review_filters(self, filters):
        if not isinstance(filters, list) or len(filters) > 100:
            raise ValueError('保存筛选须为数组，最多 100 项')
        allowed = {'id','name','libraryScope','activity','person','identityId','stage','date','format','ratingFilter','stackMode'}
        choices = {'stage': {'all','pending','edited','exports'}, 'format': {'all','jpeg','raw'},
                   'stackMode': {'flat','groups'}, 'libraryScope': {'activity','all','identities'},
                   'ratingFilter': {'all','unrated'} | {f'{prefix}:{n}' for prefix in ('exact','min') for n in range(1,6)}}
        seen = set()
        for item in filters:
            if not isinstance(item, dict) or set(item) - allowed:
                raise ValueError('保存筛选含未知字段')
            for key in ('id','name'):
                if not isinstance(item.get(key), str) or not item[key].strip() or len(item[key]) > 200:
                    raise ValueError('筛选须有有效 id 和名称')
            if item['id'] in seen:
                raise ValueError('筛选 id 不可重复')
            seen.add(item['id'])
            for key,value in item.items():
                if key in choices and (not isinstance(value,str) or value not in choices[key]):
                    raise ValueError('筛选值无效：' + key)
                if key in ('activity','identityId') and value is not None and (not isinstance(value,str) or not value):
                    raise ValueError('筛选引用无效：' + key)
                if key == 'person' and (not isinstance(value,str) or not value):
                    raise ValueError('人物筛选无效')
                if key == 'date':
                    if not isinstance(value,str) or not (value in ('all','unknown') or re.fullmatch(r'\d{4}-\d{2}-\d{2}',value)):
                        raise ValueError('日期筛选无效')
                    if value not in ('all','unknown'):
                        from datetime import date
                        date.fromisoformat(value)
        with self._settings_lock:
            previous = self._settings.get('review_filters')
            self._settings['review_filters'] = deepcopy(filters)
            try:
                self._persist()
            except BaseException:
                if previous is None:
                    self._settings.pop('review_filters', None)
                else:
                    self._settings['review_filters'] = previous
                raise
            return deepcopy(filters)
