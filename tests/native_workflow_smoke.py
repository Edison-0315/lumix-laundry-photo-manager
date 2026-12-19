"""Opt-in real WebView2 workflow checks, using only isolated synthetic files.

Run after other performance checks have stopped::

    .venv/Scripts/python.exe tests/native_workflow_smoke.py build/native-workflow

Every invocation creates a new run directory below build/. Cold startup/source
scan and first populated-library navigation are reported separately from warmed
navigation. Frame intervals are evidence, not a claim that every frame is 60 fps.
No Photoshop process is launched: only its external process-launch boundary is
replaced; the real Bridge, task service, catalog and managed-file operations run.
"""

from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path
import statistics
import sys
import time
import traceback
from uuid import uuid4


REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))


INSTRUMENT = r"""
(() => {
  const grid=document.querySelector('#gallery');
  const fixture=window.nativeWorkflow={rebuilds:[],calls:[],held:null,
    holdNextSourceReview:false,trace:null,traceDone:false,errors:[]};
  addEventListener('error',event=>fixture.errors.push(event.message));
  addEventListener('unhandledrejection',event=>fixture.errors.push(String(event.reason)));
  const replace=grid.replaceChildren.bind(grid);
  grid.replaceChildren=(...nodes)=>{
    fixture.rebuilds.push({t:performance.now(),view:window.workflowState?.view,
      scope:window.workflowState?.libraryScope});return replace(...nodes);
  };
  for(const name of ['scan','list_photos','review_state','get_preview']){
    const native=window.pywebview.api[name];
    window.pywebview.api[name]=(...args)=>{
      fixture.calls.push({name,args,t:performance.now()});
      const hold=name==='review_state'&&args[0]&&fixture.holdNextSourceReview;
      if(hold)fixture.holdNextSourceReview=false;
      return native(...args).then(value=>hold?new Promise(resolve=>{
        fixture.held={value,resolve,at:performance.now()};
      }):value);
    };
  }
  fixture.startTrace=(duration=1000)=>{
    const frames=[],started=performance.now();fixture.trace=frames;fixture.traceDone=false;
    function tick(t){
      const nav=document.querySelector('.sidebar nav'),lens=nav.querySelector('.sidebar-selection');
      const active=nav.querySelector('#all-photos.active,[data-view].active');
      const l=lens?.getBoundingClientRect(),a=active?.getBoundingClientRect();
      frames.push({t:t-started,y:l?.y??null,targetY:a?.y??null,
        lensHeight:l?.height??null,targetHeight:a?.height??null,
        navWidth:nav.clientWidth,
        opacity:document.querySelector('#workspace-dissolve')?1-(+getComputedStyle(document.querySelector('#workspace-dissolve')).opacity):+getComputedStyle(document.querySelector('main')).opacity,
        rebuilds:fixture.rebuilds.length,cards:grid.childElementCount,
        scanArrival:grid.getAnimations().some(animation=>animation.id==='source-scan-ready'),
        previews:fixture.calls.filter(call=>call.name==='get_preview').length});
      if(t-started<duration)requestAnimationFrame(tick);else fixture.traceDone=true;
    }
    requestAnimationFrame(tick);
  };
  fixture.click=selector=>{
    const node=document.querySelector(selector);if(!node)throw Error('Missing '+selector);
    node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse'}));
    node.click();
  };
  fixture.box=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
  return true;
})()
"""


def frame_summary(frames):
    assert len(frames) >= 8, "Too few frames to assess native navigation"
    gaps = [frames[0]["t"], *[b["t"] - a["t"] for a, b in zip(frames, frames[1:])]]
    gaps = [value for value in gaps if value >= 0]
    ordered = sorted(gaps)
    return {
        "frameCount": len(frames),
        "maxGapMs": max(gaps),
        "medianGapMs": statistics.median(gaps),
        "p95GapMs": ordered[min(len(ordered) - 1, int(len(ordered) * .95))],
        "gapsOver33Ms": sum(value > 33.4 for value in gaps),
        "gapsOver50Ms": sum(value > 50 for value in gaps),
        "frames": frames,
    }


def main():
    photo_count = int(os.environ.get('PIANJI_TEST_PHOTO_COUNT', '50'))
    requested = Path(sys.argv[1]) if len(sys.argv) > 1 else REPO / "build/native-workflow"
    base = requested.resolve()
    build_root = (REPO / "build").resolve()
    if not base.is_relative_to(build_root):
        raise ValueError("Smoke artifacts must stay inside this repository's build directory")
    run_root = base / (datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid4().hex[:8])
    run_root.mkdir(parents=True)
    # Avoid the real application's profile, source-review history and WebView data.
    os.environ["LOCALAPPDATA"] = str(run_root / "local-app-data")
    from PIL import Image, ImageDraw
    import webview
    import pianji.bridge as bridge_module
    from pianji.bridge import Bridge
    from pianji.discovery import scan_source
    from pianji.photoshop import open_in_photoshop as actual_open
    from pianji.window_motion import bind_window_motion

    source, output = run_root / "synthetic-source", run_root / "synthetic-exports"
    source.mkdir()
    output.mkdir()
    for index in range(photo_count):
        image = Image.new("RGB", (480, 320), ((31 + index * 31) % 256, (75 + index * 17) % 256, 120))
        ImageDraw.Draw(image).text((24, 24), f"SYNTHETIC WORKFLOW {index:02}", fill="white")
        exif = Image.Exif()
        exif[270] = f"Native workflow synthetic fixture {index}"
        image.save(source / f"workflow-{index:02}.jpg", exif=exif)
    source_before = {file.name: file.read_bytes() for file in source.iterdir()}
    executable = run_root / "Fake-Photoshop.exe"
    executable.write_bytes(b"Native smoke placeholder; never executed")
    opened = []

    def fake_open(library, photo_id, format, executable_path, **kwargs):
        def record_launch(command, **launch_options):
            opened.append({"photo_id": photo_id, "command": command, "options": launch_options})
        return actual_open(library, photo_id, format, executable_path, launcher=record_launch, **kwargs)

    bridge_module.open_in_photoshop = fake_open
    bridge = Bridge(run_root / "config", dialog=lambda kind: str(source) if kind == "source" else str(output) if kind == "export_folder" else None)
    bridge._settings["photoshop"] = str(executable)
    bridge._switch_library(run_root / "library")
    bridge._lib.import_groups(scan_source(source), "原生工作流测试")
    result = {"photoCount": photo_count, "artifactRoot": str(run_root), "routes": [],
              "frameBudgetMs": 100, "cold": {}, "photoshopLaunches": opened}
    started = time.monotonic()
    window = webview.create_window("LUMIX synthetic workflow smoke", str(REPO / "pianji/ui/index.html"),
                                   js_api=bridge, width=1440, height=960)
    bridge._window = window
    cleanup = bind_window_motion(window, bridge._close, bridge._confirm_review_close)

    def evaluate(script):
        return window.evaluate_js(script)

    def wait(script, timeout=25):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            value = evaluate(script)
            if value:
                return value
            time.sleep(.025)
        raise TimeoutError(script)

    def route(selector, *, cold=False, hold_review=False):
        before = evaluate("nativeWorkflow.rebuilds.length")
        evaluate(f"nativeWorkflow.holdNextSourceReview={str(hold_review).lower()};nativeWorkflow.startTrace();nativeWorkflow.click({json.dumps(selector)})")
        if hold_review:
            wait("Boolean(nativeWorkflow.held)")
            wait(f"document.querySelectorAll('.photo').length==={photo_count}&&!document.querySelector('#gallery').hasAttribute('aria-busy')")
            evaluate("nativeWorkflow.reviewCard=document.querySelector('.photo');nativeWorkflow.reviewBaseline=nativeWorkflow.rebuilds.length;nativeWorkflow.held.resolve(nativeWorkflow.held.value);nativeWorkflow.held=null")
        wait("nativeWorkflow.traceDone")
        wait("!document.querySelector('#gallery').hasAttribute('aria-busy')")
        report = frame_summary(evaluate("nativeWorkflow.trace"))
        report.update({"selector": selector, "gridRebuilds": evaluate("nativeWorkflow.rebuilds.length") - before})
        assert report["gridRebuilds"] == 1, f"Navigation should draw once, not add a review-sync redraw: {report}"
        if hold_review:
            report["syncExtraRebuilds"] = evaluate("nativeWorkflow.rebuilds.length-nativeWorkflow.reviewBaseline")
            report["cardPreservedAfterReview"] = evaluate("nativeWorkflow.reviewCard===document.querySelector('.photo')")
            assert report["syncExtraRebuilds"] == 0, "Unchanged review acknowledgement rebuilt the source grid"
            assert report["cardPreservedAfterReview"], "Unchanged review acknowledgement replaced source cards"
        if not result["reducedMotion"]:
            assert len({round(frame["y"], 1) for frame in report["frames"] if frame["y"] is not None}) >= 5, "Missing intermediate native navigation positions"
        last = report["frames"][-1]
        assert last["targetY"] is not None, "No active top navigation target"
        center_error = abs((last["y"] + last["lensHeight"] / 2) - (last["targetY"] + last["targetHeight"] / 2))
        report["settledCenterErrorPx"] = center_error
        assert center_error < 2, "Top navigation highlight did not settle on its active target"
        if cold:
            result["cold"][cold if isinstance(cold, str) else "firstLibraryNavigation"] = report
        else:
            result["routes"].append(report)
            assert report["maxGapMs"] < result["frameBudgetMs"], f"Native warm route exceeded 100 ms frame budget: {selector}: {report['maxGapMs']:.1f} ms"

    def run():
        try:
            wait("Boolean(document.querySelector('#activities [data-activity]'))&&Boolean(window.pywebview?.api?.scan)")
            result["cold"]["startupToActivitiesMs"] = (time.monotonic() - started) * 1000
            evaluate(INSTRUMENT)
            evaluate("window.workflowStateReady=false;import('./store.js').then(module=>{window.workflowState=module.state;window.workflowStateReady=true})")
            wait("window.workflowStateReady")
            result["reducedMotion"] = evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
            scan_started = time.monotonic()
            evaluate("nativeWorkflow.startTrace(1800);nativeWorkflow.click('#choose-source')")
            wait(f"workflowState.scanId&&workflowState.sourcePhotos.length==={photo_count}&&!workflowState.busy", timeout=40)
            wait(f"document.querySelectorAll('.photo').length==={photo_count}&&!document.querySelector('#gallery').hasAttribute('aria-busy')")
            result["cold"]["actualSourceScanAndFirstGridMs"] = (time.monotonic() - scan_started) * 1000
            wait("nativeWorkflow.traceDone")
            result["cold"]["sourceScanFrames"] = frame_summary(evaluate("nativeWorkflow.trace"))
            if not result["reducedMotion"]:
                assert any(frame["scanArrival"] for frame in result["cold"]["sourceScanFrames"]["frames"]), "Completed scan must reveal its first gallery"
            assert len(bridge._scans) == 1, "Actual source scan should publish exactly one scan"
            route('[data-view="library"]', cold=True)
            route("#all-photos", cold="firstAllPhotosNavigation")
            route('[data-view="sd"]', hold_review=True)
            for _ in range(3):
                route('[data-view="library"]')
                route("#all-photos")
                route('[data-view="sd"]', hold_review=True)
            widths = {frame["navWidth"] for report in result["routes"] for frame in report["frames"]}
            result["warmNavigationWidths"] = sorted(widths)
            assert len(widths) == 1, "Classic scrollbar changed top navigation width"
            result["sourceScanCalls"] = evaluate("nativeWorkflow.calls.filter(call=>call.name==='scan').length")
            assert result["sourceScanCalls"] == 1, "Returning to a loaded source must not scan it again"
            route("#all-photos")
            evaluate("nativeWorkflow.click('[data-stage=pending]')")
            wait(f"document.querySelectorAll('.photo').length==={photo_count}")
            ids = evaluate("Array.from(document.querySelectorAll('.photo')).slice(0,2).map(node=>node.dataset.id)")
            for ident in ids:
                evaluate(f"nativeWorkflow.click('.photo[data-id=\"{ident}\"]')")
            result["singleClickSelection"] = evaluate("Array.from(document.querySelectorAll('.photo.checked')).map(node=>node.dataset.id)")
            assert result["singleClickSelection"] == ids, "Single clicks must accumulate the two visible photo selections"
            wait("Array.from(document.querySelectorAll('#inspector button')).some(b=>b.textContent.trim()==='按队列修图 (2)')")
            evaluate("Array.from(document.querySelectorAll('#inspector button')).find(b=>b.textContent.trim()==='按队列修图 (2)').click()")
            wait("document.querySelector('#edit-task-status:not([hidden])')&&!workflowState.busy")
            wait("workflowState.editTask?.queue?.total===2")
            assert len(opened) == 1 and opened[0]["photo_id"] == ids[0], "Only the first queued photo may launch"
            assert bridge._lib.catalog.photo(ids[0])["edited"] == 1
            assert bridge._lib.catalog.photo(ids[1])["edited"] == 0, "Waiting queue entry must remain unedited"
            wait("document.querySelector('#edit-task-detail .queue-current')&&!document.querySelector('#edit-task-detail').hidden")
            evaluate("nativeWorkflow.click('#edit-task-status .edit-task-summary')")
            wait("document.querySelector('#edit-task-detail').hidden")
            result["editBar"] = evaluate("({collapsed:nativeWorkflow.box(document.querySelector('#edit-task-status')),gallery:nativeWorkflow.box(document.querySelector('#gallery'))})")
            assert result["editBar"]["collapsed"]["height"] <= 62, "Collapsed edit progress is not compact"
            assert result["editBar"]["collapsed"]["y"] >= result["editBar"]["gallery"]["y"] + result["editBar"]["gallery"]["height"] - 1, "Edit progress must sit below the grid"
            evaluate(r"""(()=>{
              nativeWorkflow.detailFrames=[];nativeWorkflow.detailDone=false;
              nativeWorkflow.statusCard=document.querySelector('.photo');nativeWorkflow.statusRebuilds=nativeWorkflow.rebuilds.length;
              const start=performance.now();function frame(t){const panel=document.querySelector('#edit-task-detail');nativeWorkflow.detailFrames.push({t:t-start,opacity:+getComputedStyle(panel).opacity,transform:getComputedStyle(panel).transform,gallery:nativeWorkflow.box(document.querySelector('#gallery'))});if(t-start<420)requestAnimationFrame(frame);else nativeWorkflow.detailDone=true}requestAnimationFrame(frame);
              nativeWorkflow.click('#edit-task-status .edit-task-summary');
            })()""")
            wait("nativeWorkflow.detailDone")
            detail = evaluate("nativeWorkflow.detailFrames")
            result["editBar"]["expansionFrames"] = detail
            baseline = result["editBar"]["gallery"]
            assert all(abs(frame["gallery"]["height"] - baseline["height"]) < 1 and abs(frame["gallery"]["y"] - baseline["y"]) < 1 for frame in detail), "Expanded details squeezed or moved the grid"
            if not result["reducedMotion"]:
                assert any(.01 < frame["opacity"] < .99 for frame in detail), "No intermediate edit-detail animation opacity"
            # Two real UI task polls must leave the current photo grid untouched.
            deadline = time.monotonic() + 2.3
            while time.monotonic() < deadline:
                time.sleep(.05)
            assert evaluate("nativeWorkflow.statusCard===document.querySelector('.photo')&&nativeWorkflow.statusRebuilds===nativeWorkflow.rebuilds.length"), "Status-only task polling rebuilt the native photo grid"
            evaluate("nativeWorkflow.click('#edit-task-status .edit-task-summary')")
            wait("document.querySelector('#edit-task-detail').hidden")
            result["editBar"]["collapsedAgain"] = evaluate("nativeWorkflow.box(document.querySelector('#edit-task-status'))")
            assert result["editBar"]["collapsedAgain"]["height"] <= 62
            def queue_click(label):
                selector = "Array.from(document.querySelectorAll('#edit-task-detail button')).find(b=>b.textContent.trim()===" + json.dumps(label) + ")"
                wait("Boolean(" + selector + ")")
                evaluate(selector + ".click()")
            evaluate("nativeWorkflow.click('#edit-task-status .edit-task-summary')")
            queue_click("暂停队列")
            wait("workflowState.editTask?.paused===true")
            for index, ident in enumerate(ids):
                exported = output / (bridge._lib.catalog.photo(ident)["stem"] + ".jpg")
                Image.new("RGB", (480, 320), (44, index * 90, 120)).save(exported)
                if index == 0:
                    time.sleep(2.4)
                    assert not bridge._lib.catalog.photo(ident)['primary_export_id'] and len(opened)==1
                    queue_click("恢复队列")
                    result['pausedExportHeld'] = True
                    wait(f"workflowState.editTask?.photo_id==={json.dumps(ids[1])} && workflowState.editTask.open_state==='opened'")
                    assert len(opened) == 2 and opened[1]["photo_id"] == ids[1]
                    late = output / (exported.stem + "_v2.jpg")
                    Image.new("RGB", (480, 320), "blue").save(late)
                    wait("workflowState.editTask?.error?.includes('_v2.jpg')")
                    assert not bridge._lib.catalog.photo(ids[1])['primary_export_id']
                    assert late.is_file()
                    result["lateExportBlocked"] = True
                else:
                    wait("workflowState.editTask===null")
                assert bridge._lib.catalog.photo(ident)["primary_export_id"], "JPEG did not reach the photo's final versions"
            result["inspectorQueueCompleted"] = ids
            wait("!workflowState.busy&&document.querySelectorAll('.photo').length>=2")
            extras = evaluate("Array.from(document.querySelectorAll('.photo')).filter(n=>!"+json.dumps(ids)+".includes(n.dataset.id)).slice(0,2).map(n=>n.dataset.id)")
            if len(extras)==2:
                for ident in extras:
                    evaluate(f"nativeWorkflow.click('.photo[data-id=\"{ident}\"]')")
                wait("Array.from(document.querySelectorAll('#inspector button')).some(b=>b.textContent.trim()==='按队列修图 (2)')")
                evaluate("Array.from(document.querySelectorAll('#inspector button')).find(b=>b.textContent.trim()==='按队列修图 (2)').click()")
                wait("workflowState.editTask?.queue?.total===2&&!workflowState.busy")
                queue_click("跳过当前")
                wait("workflowState.editTask?.queue?.skipped_ids?.length===1")
                queue_click("跳过当前")
                wait("workflowState.editTask===null")
                assert all(not bridge._lib.catalog.photo(i)['edited'] for i in extras)
                result['untouchedSkipsRestored'] = len(extras)
            # Inject a read failure without changing any source files. All other
            # steps run through the real UI, task dispatcher and library.
            from pianji.services import imports
            evaluate("nativeWorkflow.click('[data-view=sd]')")
            wait("workflowState.view==='sd' && document.querySelectorAll('.photo').length>=2")
            wait("document.querySelector('.photo .import-state.complete')")
            picked = evaluate("Array.from(document.querySelectorAll('.photo')).slice(0,2).map(n=>{n.click();return n.dataset.id})")
            evaluate("nativeWorkflow.click('#selection-count')")
            wait("document.querySelectorAll('#modal .pick-result').length===2")
            evaluate("nativeWorkflow.click('#modal button.primary')")
            wait("!document.querySelector('#modal').open")
            saved_scan = evaluate("workflowState.scanId")
            evaluate("nativeWorkflow.click('#choose-source')")
            wait("!workflowState.busy && document.querySelector('#modal[open] button.primary')?.textContent.includes('继续选片')")
            evaluate("nativeWorkflow.click('#modal button.primary')")
            wait("workflowState.selected.sd.size===2 && !document.querySelector('#modal').open")
            assert set(evaluate("Array.from(workflowState.selected.sd)")) == set(picked)
            assert evaluate("workflowState.scanId") != saved_scan
            result['explicitRescanRestored'] = len(picked)
            evaluate("nativeWorkflow.click('#import')")
            wait("document.querySelector('#modal[open] select')")
            evaluate("Array.from(document.querySelectorAll('#modal button')).find(b=>b.textContent.trim()==='新建活动').click()")
            wait("document.querySelector('#modal input')")
            evaluate("document.querySelector('#modal input').value='重试验证';nativeWorkflow.click('#modal button.primary')")
            wait("document.querySelector('#modal select')?.value==='重试验证'")
            failed_path = Path(bridge._scans[evaluate("workflowState.scanId")][picked[1]].files[0].path)
            real_digest = imports.digest
            def interrupt_once(path):
                if Path(path) == failed_path:
                    raise OSError("synthetic card read failure")
                return real_digest(path)
            try:
                imports.digest = interrupt_once
                evaluate("nativeWorkflow.click('#modal button.primary')")
                wait("!workflowState.busy && document.querySelector('#modal[open] button.primary')?.textContent.includes('重试 1 张')")
                assert evaluate("Array.from(workflowState.selected.sd)") == picked[1:]
            finally:
                imports.digest = real_digest
            evaluate("nativeWorkflow.click('#modal button.primary')")
            wait("!workflowState.busy && workflowState.selected.sd.size===0 && !document.querySelector('#modal').open")
            activity = evaluate("workflowState.activities.find(a=>a.name==='重试验证').id")
            assert len(bridge._lib.catalog.photos(activity)) == 2
            result["retryImport"] = {"submitted": 2, "retried": 1, "finalCount": 2}
            evaluate("nativeWorkflow.click('#number-lookup')")
            wait("document.querySelector('#lookup-text')")
            evaluate("const input=document.querySelector('#lookup-text');input.value='workflow-01.jpg，workflow-00.jpg';input.dispatchEvent(new Event('input'))")
            wait("document.querySelectorAll('#modal .pick-result[aria-pressed=true]').length===2")
            assert evaluate("Array.from(document.querySelectorAll('#modal .pick-copy strong')).map(n=>n.textContent)") == ['workflow-01', 'workflow-00']
            result['lookupOrderVerified'] = True
            evaluate("document.querySelector('#modal').close()")
            assert {file.name: file.read_bytes() for file in source.iterdir()} == source_before, "Synthetic source was modified"
            result["browserErrors"] = evaluate("nativeWorkflow.errors")
            assert not result["browserErrors"], result["browserErrors"]
            result["pass"] = True
        except BaseException:
            result["error"] = traceback.format_exc()
        finally:
            try:
                result["bridgeTask"] = bridge.get_edit_task()
                result["actualScanCount"] = len(bridge._scans)
            except BaseException:
                result["finalInspectionError"] = traceback.format_exc()
            (run_root / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            window.destroy()

    try:
        webview.start(run, gui="edgechromium", storage_path=str(run_root / "webview"), private_mode=True)
    finally:
        cleanup()
    print(json.dumps({"pass": result.get("pass", False), "artifact": str(run_root / "result.json"),
                      "cold": {key: value for key, value in result["cold"].items() if isinstance(value, (int, float))},
                      "warmMaxGapsMs": [round(report["maxGapMs"], 2) for report in result["routes"]],
                      "error": result.get("error")}, ensure_ascii=False, indent=2))
    return 0 if result.get("pass") and not result.get("error") else 1


if __name__ == "__main__":
    sys.exit(main())
