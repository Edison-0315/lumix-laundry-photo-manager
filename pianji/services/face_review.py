"""Local face-recognition correction: candidate suggestions, passerby ignore, and reference enrichment."""
import json
import numpy as np
from ..faces import normalized


def _parse_vec(raw):
    if not raw:
        return None
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
        return normalized(data)
    except Exception:
        return None


def list_face_review(library, activity_id):
    with library.lock:
        library._ready()
        if not activity_id:
            raise ValueError("请先选择一个活动")
        people = library.catalog.people(activity_id)
        people_by_id = {p["id"]: p for p in people}
        regular = [p for p in people if not p.get("role")]
        known = []
        for p in regular:
            vec = _parse_vec(p.get("embedding"))
            if vec is not None:
                known.append((p["id"], p["name"], vec))

        photos = library.catalog.photos(activity_id)
        ids = [p["id"] for p in photos]
        faces_by_photo = {}
        for offset in range(0, len(ids), 400):
            batch = ids[offset:offset + 400]
            if not batch:
                continue
            placeholders = ",".join("?" for _ in batch)
            for row in library.catalog.rows(
                f"SELECT id,photo_id,box,identity_id,manual,embedding,confidence,COALESCE(ignored,0) AS ignored "
                f"FROM photo_faces WHERE photo_id IN ({placeholders}) ORDER BY rowid",
                batch,
            ):
                faces_by_photo.setdefault(row["photo_id"], []).append(row)

        items = []
        for p in photos:
            person = people_by_id.get(p["person_id"], {})
            role = person.get("role")
            raw_faces = faces_by_photo.get(p["id"], [])
            active_faces = [f for f in raw_faces if not f["ignored"]]
            low_conf = any((f.get("confidence") or 1.0) < 0.85 for f in active_faces)
            is_uncertain = role in ("unclassified", "group") or low_conf or len(raw_faces) > 1
            if not is_uncertain:
                continue

            face_entries = []
            photo_scores = {}
            for f in raw_faces:
                box = None
                try:
                    box = json.loads(f["box"]) if f.get("box") else None
                except Exception:
                    box = None
                vec = _parse_vec(f.get("embedding"))
                cands = []
                if vec is not None and not f["ignored"]:
                    scored = []
                    for pid, pname, pvec in known:
                        sim = float(vec @ pvec)
                        if sim >= 0.30:
                            scored.append((sim, pid, pname))
                    scored.sort(reverse=True)
                    for sim, pid, pname in scored[:3]:
                        pct = int(max(0, min(100, round(sim * 100))))
                        cands.append({"person_id": pid, "name": pname, "score": pct})
                        if pid not in photo_scores or pct > photo_scores[pid]["score"]:
                            photo_scores[pid] = {"person_id": pid, "name": pname, "score": pct}
                face_entries.append({
                    "id": f["id"],
                    "box": box,
                    "confidence": round(float(f.get("confidence") or 0.0), 3),
                    "ignored": bool(f["ignored"]),
                    "candidates": cands,
                })

            top_candidates = sorted(photo_scores.values(), key=lambda x: -x["score"])[:3]
            if role == "unclassified":
                reason = "待分类"
            elif role == "group":
                reason = f"合照 / {len(active_faces)} 张人脸"
            elif low_conf:
                reason = "识别置信度偏低"
            else:
                reason = f"检测到 {len(raw_faces)} 张人脸"

            items.append({
                "photo_id": p["id"],
                "stem": p["stem"],
                "person_id": p["person_id"],
                "person_name": person.get("name") or "待分类",
                "person_role": role,
                "manual_person": bool(p.get("manual_person")),
                "reason": reason,
                "faces": face_entries,
                "candidates": top_candidates,
            })

        return {
            "activity_id": activity_id,
            "items": items,
            "people": [
                {"id": p["id"], "name": p["name"], "has_embedding": bool(p.get("embedding"))}
                for p in regular
            ],
        }


def ignore_background_face(library, photo_id, face_id, ignored=True):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            row = db.execute(
                "SELECT id FROM photo_faces WHERE id=? AND photo_id=?",
                (face_id, photo_id),
            ).fetchone()
            if not row:
                raise ValueError("未找到对应的人脸记录")
            db.execute(
                "UPDATE photo_faces SET ignored=? WHERE id=? AND photo_id=?",
                (1 if ignored else 0, face_id, photo_id),
            )
            remaining = db.execute(
                "SELECT COUNT(*) AS n FROM photo_faces WHERE photo_id=? AND COALESCE(ignored,0)=0",
                (photo_id,),
            ).fetchone()["n"]
        return {
            "photo_id": photo_id,
            "face_id": face_id,
            "ignored": bool(ignored),
            "active_faces": int(remaining),
        }


def add_person_reference(library, activity_id, person_id, photo_id, engine_factory):
    with library.lock:
        library._ready()
        person = library.catalog.person(person_id)
        if person["activity_id"] != activity_id:
            raise ValueError("人物不属于当前活动")
        if person.get("role"):
            raise ValueError("合照和待分类不能设置参考样本")
        photo = library.catalog.photo(photo_id)
        if photo["activity_id"] != activity_id:
            raise ValueError("照片不属于当前活动")

        # Prefer largest non-ignored stored face embedding; otherwise run local detector on demand.
        rows = library.catalog.rows(
            "SELECT box,embedding FROM photo_faces WHERE photo_id=? AND COALESCE(ignored,0)=0 AND embedding IS NOT NULL",
            (photo_id,),
        )
        new_vec = None
        best_area = -1.0
        for row in rows:
            vec = _parse_vec(row.get("embedding"))
            if vec is None:
                continue
            area = 0.0
            try:
                box = json.loads(row["box"]) if row.get("box") else None
                if box and len(box) == 4:
                    area = float(box[2]) * float(box[3])
            except Exception:
                area = 0.0
            if area >= best_area:
                best_area = area
                new_vec = vec

        if new_vec is None:
            engine = engine_factory()
            result = engine.detect_and_embed(library.group(photo_id))
            if not result.faces:
                raise ValueError("未在这张照片中检测到可用人脸，无法设为参考照")
            largest = max(result.faces, key=lambda f: f.box[2] * f.box[3])
            new_vec = normalized(largest.embedding)

        old_vec = _parse_vec(person.get("embedding"))
        blended = normalized(old_vec * 0.7 + new_vec * 0.3) if old_vec is not None else normalized(new_vec)
        with library.catalog.connect() as db:
            db.execute(
                "UPDATE people SET embedding=? WHERE id=?",
                (json.dumps(blended.tolist()), person_id),
            )
        return {
            "activity_id": activity_id,
            "person_id": person_id,
            "photo_id": photo_id,
            "updated": True,
        }
