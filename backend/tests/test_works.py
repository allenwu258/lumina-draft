import json
import copy
import shutil

import pytest
from sqlalchemy import Column, MetaData, String, Table, create_engine, insert, inspect, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.schema import CreateTable

from backend.app import db as database, export_service, scene_service, works_service
from backend.app.db import Base, Outline, PageScene, PageTask, PptxExport, Run, Work, WorkPage, session_scope, utcnow
from backend.tests.test_exports import add_outline, export_queue, save_scene
from backend.tests.test_provider_management import managed_client
from backend.tests.test_scenes import scene_queue, seed_pages, wait_until


def source_hash(presentation_id, batch_id=None):
    with session_scope() as db:
        return export_service.source_summary(db, presentation_id, batch_id)["source_hash"]


def create_work(client, presentation_id, key, batch_id=None):
    response = client.post(
        f"/api/v1/presentations/{presentation_id}/works",
        headers={"Idempotency-Key": key},
        json={
            "expected_source_hash": source_hash(presentation_id, batch_id),
            **({"batch_id": batch_id} if batch_id else {}),
        },
    )
    return response


def prepare_work(client, presentation_id, batch_id=None):
    response = create_work(client, presentation_id, "create-work-test-key-0001", batch_id)
    assert response.status_code == 201, response.text
    return response.json()["work"]["id"]


def test_create_work_is_idempotent_revisioned_and_asset_independent(
    export_queue, monkeypatch, tmp_path
):
    client, _, _ = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, _, pages = seed_pages(2)
    add_outline(presentation_id, pages)
    save_scene(pages[0], image_color=(30, 140, 90, 255))
    save_scene(pages[1])

    first = create_work(client, presentation_id, "create-work-test-key-0001")
    assert first.status_code == 201, first.text
    first_id = first.json()["work"]["id"]
    assert create_work(client, presentation_id, "create-work-test-key-0001").json()["work"]["id"] == first_id
    second = create_work(client, presentation_id, "create-work-test-key-0002")
    assert second.status_code == 201 and second.json()["work"]["id"] != first_id

    work = client.get(f"/api/v1/works/{first_id}").json()
    assert [page["position"] for page in work["pages"]] == [1, 2]
    first_page = work["pages"][0]
    page_response = client.get(
        f"/api/v1/works/{first_id}/pages/{first_page['id']}"
    )
    assert page_response.status_code == 200
    assert len(page_response.headers["etag"].strip('"')) == 64
    page_document = page_response.json()
    assert page_document["id"] == first_page["id"]
    assert page_document["position"] == first_page["position"]
    assert page_document["title"] == first_page["title"]
    scene = page_document["scene"]
    asset = scene["assets"][0]
    with session_scope() as db:
        source_scene = db.scalar(select(PageScene).where(PageScene.page_task_id == pages[0].id))
        source_folder = scene_service.SCENE_ROOT / source_scene.asset_dir
    shutil.rmtree(source_folder)
    saved_asset = client.get(
        f"/api/v1/works/{first_id}/pages/{first_page['id']}/assets/{asset['id']}"
    )
    assert saved_asset.status_code == 200 and saved_asset.content[:8] == b"\x89PNG\r\n\x1a\n"

    saved = client.patch(
        f"/api/v1/works/{first_id}", json={"name": "独立作品", "base_revision": 1}
    )
    assert saved.status_code == 200 and saved.json()["revision"] == 2
    conflict = client.patch(
        f"/api/v1/works/{first_id}", json={"name": "旧标签页", "base_revision": 1}
    )
    assert conflict.status_code == 409

    assert client.get("/api/v1/works").status_code == 200


def test_agent_batch_work_creation_uses_the_selected_batch(export_queue, monkeypatch, tmp_path):
    client, _, _ = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, run_id, pages = seed_pages(1)
    add_outline(presentation_id, pages)
    with session_scope() as db:
        outline = db.scalar(select(Outline).where(Outline.presentation_id == presentation_id))
        run = db.get(Run, run_id)
        run.batch_id, run.outline_id = run.id, outline.id
        db.get(PageTask, pages[0].id).batch_id = run.id
        batch_id = run.id
    save_scene(pages[0])

    response = create_work(client, presentation_id, "create-agent-batch-key-0001", batch_id)
    assert response.status_code == 201, response.text
    with session_scope() as db:
        work = db.get(Work, response.json()["work"]["id"])
        source = json.loads(work.source_json)
        assert source["batch_id"] == batch_id
        stored_pages = db.scalars(select(WorkPage).where(WorkPage.work_id == work.id)).all()
        assert len(stored_pages) == 1


def test_work_page_save_persists_scene_editor_state_and_checks_revision(
    export_queue, monkeypatch, tmp_path
):
    client, _, _ = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, _, pages = seed_pages(1)
    add_outline(presentation_id, pages)
    save_scene(pages[0])
    work_id = prepare_work(client, presentation_id)
    page = client.get(f"/api/v1/works/{work_id}").json()["pages"][0]
    document = client.get(f"/api/v1/works/{work_id}/pages/{page['id']}").json()
    editor = {"version": 1, "text": {"text-node": {"align": "center"}}}

    saved = client.put(
        f"/api/v1/works/{work_id}/pages/{page['id']}",
        json={
            "base_revision": 1,
            "scene": document["scene"],
            "editor": editor,
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["work_revision"] == 2
    assert saved.json()["editor"] == editor
    refreshed = client.get(f"/api/v1/works/{work_id}/pages/{page['id']}").json()
    assert refreshed["editor"] == editor

    conflict = client.put(
        f"/api/v1/works/{work_id}/pages/{page['id']}",
        json={"base_revision": 1, "scene": document["scene"], "editor": editor},
    )
    assert conflict.status_code == 409

    invalid = dict(document["scene"])
    invalid["assets"] = [{"id": "invalid"}]
    rejected = client.put(
        f"/api/v1/works/{work_id}/pages/{page['id']}",
        json={"base_revision": 2, "scene": invalid, "editor": editor},
    )
    assert rejected.status_code == 409


def test_work_page_v2_cluster_state_checks_member_identity_and_order(
    export_queue, monkeypatch, tmp_path
):
    client, _, _ = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, _, pages = seed_pages(1)
    add_outline(presentation_id, pages)
    save_scene(pages[0])
    work_id = prepare_work(client, presentation_id)
    page_id = client.get(f"/api/v1/works/{work_id}").json()["pages"][0]["id"]
    url = f"/api/v1/works/{work_id}/pages/{page_id}"
    scene = client.get(url).json()["scene"]
    owner_id = "cluster_owner"
    original_id = "cluster_first"
    original_path = "main/cluster/first"
    style = {
        "fontFamily": "Arial",
        "fontSize": 24,
        "fontWeight": "400",
        "fontStyle": "normal",
        "color": "#000000",
        "letterSpacing": 0,
        "decoration": "none",
    }
    original_frame = {"x": 40, "y": 50, "width": 48, "height": 24}
    original_run = original_id + "_run"
    scene["nodes"] = [
        {"id": owner_id, "sourcePath": "main/cluster", "kind": "group", "tagName": "div",
         "frame": {"x": 0, "y": 0, "width": 800, "height": 450}, "opacity": 1, "clip": None},
        {"id": original_id, "sourcePath": original_path, "kind": "text", "frame": original_frame,
         "text": {"ownerId": owner_id, "sourceText": "权力",
                  "paragraphs": [{"runs": [{"id": original_run, "sourceStart": 0, "sourceEnd": 2, "style": style}]}],
                  "lines": [{"frame": original_frame, "baseline": 68,
                             "fragments": [{"runId": original_run, "sourceStart": 0, "sourceEnd": 2,
                                            "displayText": "权力", "frame": original_frame,
                                            "baseline": 68, "measuredWidth": 48}]}]}},
    ]
    scene["paintOps"] = [
        {"op": "begin", "nodeId": owner_id},
        {"op": "draw", "nodeId": original_id},
        {"op": "end", "nodeId": owner_id},
    ]
    scene["textInventory"] = [{"sourcePath": original_path, "sourceText": "权力", "nodeId": original_id,
                               "reason": None, "target": {"kind": "text", "nodeId": original_id}}]
    original = next(node for node in scene["nodes"] if node["id"] == original_id)
    original_line = next(line for line in original["text"]["lines"] if line["fragments"])
    member_id = original["id"] + "_continuation"
    source_path = original["sourcePath"] + "/continuation"
    run_id = member_id + "_run"
    frame = {
        "x": original_line["frame"]["x"] + original_line["frame"]["width"],
        "y": original_line["frame"]["y"],
        "width": max(1, style["fontSize"]),
        "height": original_line["frame"]["height"],
    }
    scene["nodes"].append({
        "id": member_id,
        "sourcePath": source_path,
        "kind": "text",
        "frame": frame,
        "text": {
            "ownerId": original["text"]["ownerId"],
            "sourceText": "续",
            "paragraphs": [{"runs": [{"id": run_id, "sourceStart": 0, "sourceEnd": 1, "style": style}]}],
            "lines": [{
                "frame": frame,
                "baseline": original_line["baseline"],
                "fragments": [{
                    "runId": run_id,
                    "sourceStart": 0,
                    "sourceEnd": 1,
                    "displayText": "续",
                    "frame": frame,
                    "baseline": original_line["baseline"],
                    "measuredWidth": frame["width"],
                }],
            }],
        },
    })
    wrapper_id = "cluster_continuation_group"
    scene["nodes"].append({
        "id": wrapper_id,
        "sourcePath": original["sourcePath"] + "/continuation-wrapper",
        "kind": "group",
        "tagName": "span",
        "frame": {"x": 40, "y": 50, "width": 800, "height": 24},
        "opacity": 1,
        "clip": None,
    })
    draw_index = next(index for index, operation in enumerate(scene["paintOps"])
                      if operation["op"] == "draw" and operation["nodeId"] == original["id"])
    scene["paintOps"][draw_index + 1:draw_index + 1] = [
        {"op": "begin", "nodeId": wrapper_id},
        {"op": "draw", "nodeId": member_id},
        {"op": "end", "nodeId": wrapper_id},
    ]
    scene["textInventory"].append({
        "sourcePath": source_path,
        "sourceText": "续",
        "nodeId": member_id,
        "reason": None,
        "target": {"kind": "text", "nodeId": member_id},
    })
    with session_scope() as db:
        stored = db.get(WorkPage, page_id)
        stored.scene_json = scene_service.canonical(scene)
        stored.scene_hash = scene_service.digest(stored.scene_json)

    owner_id = original["text"]["ownerId"]
    cluster_id = f"text-cluster:{owner_id}:{original['id']},{member_id}"
    state = {
        "version": 2,
        "text": {},
        "clusters": {
            cluster_id: {
                "memberNodeIds": [original["id"], member_id],
                "layout": {
                    "align": "left",
                    "box": {"x": 0, "y": 0, "width": 800, "height": 450},
                    "baseline": original_line["baseline"],
                    "lineHeight": 24,
                    "firstLineIndent": 0,
                },
            },
        },
    }
    saved = client.put(url, json={"base_revision": 1, "scene": scene, "editor": state})
    assert saved.status_code == 200, saved.text
    assert saved.json()["editor"] == state

    invalid = copy.deepcopy(state)
    invalid["clusters"][cluster_id]["memberNodeIds"] = [original["id"], original["id"]]
    duplicate = client.put(url, json={"base_revision": 2, "scene": scene, "editor": invalid})
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"]["code"] == "EDITOR_STATE_INVALID"


def test_work_export_freezes_the_requested_revision(export_queue, monkeypatch, tmp_path):
    client, worker, start = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, _, pages = seed_pages(1)
    add_outline(presentation_id, pages)
    save_scene(pages[0])
    work_id = prepare_work(client, presentation_id)

    worker.hold_export = True
    first = client.post(
        f"/api/v1/works/{work_id}/exports", json={"expected_revision": 1}
    )
    assert first.status_code == 202, first.text
    first_record = first.json()
    start()
    wait_until(lambda: worker.exports)

    saved = client.patch(
        f"/api/v1/works/{work_id}", json={"name": "修订后的作品", "base_revision": 1}
    )
    assert saved.status_code == 200 and saved.json()["revision"] == 2
    second = client.post(
        f"/api/v1/works/{work_id}/exports", json={"expected_revision": 2}
    )
    assert second.status_code == 202, second.text

    with session_scope() as db:
        first_export = db.get(export_service.PptxExport, first_record["id"])
        first_manifest = json.loads(first_export.input_manifest_json)
        second_export = db.get(export_service.PptxExport, second.json()["id"])
        second_manifest = json.loads(second_export.input_manifest_json)
    assert first_manifest["title"] != second_manifest["title"]
    assert first_manifest["pages"][0]["scene_hash"] == second_manifest["pages"][0]["scene_hash"]

    worker.hold_export = False
    finished = wait_until(
        lambda: (
            states
            if all(
                (states := [
                    client.get(f"/api/v1/exports/{record_id}").json()["status"]
                    for record_id in (first_record["id"], second.json()["id"])
                ])
            ) and all(state in {"SUCCEEDED", "FAILED"} for state in states)
            else None
        ),
        timeout=25,
    )
    assert finished == ["SUCCEEDED", "SUCCEEDED"]
    assert client.get(f"/api/v1/exports/{first_record['id']}/file").status_code == 200
    assert client.get(f"/api/v1/exports/{second.json()['id']}/file").status_code == 200


def test_legacy_text_position_is_repaired_in_page_and_export_snapshots(
    export_queue, monkeypatch, tmp_path
):
    client, _, _ = export_queue
    monkeypatch.setattr(works_service, "OBJECT_ROOT", tmp_path / "objects")
    monkeypatch.setattr(works_service, "SCENE_ROOT", scene_service.SCENE_ROOT)
    presentation_id, _, pages = seed_pages()
    add_outline(presentation_id, pages)
    save_scene(pages[0])
    work_id = prepare_work(client, presentation_id)
    page_id = client.get(f"/api/v1/works/{work_id}").json()["pages"][0]["id"]
    url = f"/api/v1/works/{work_id}/pages/{page_id}"
    line = {
        "frame": {"x": 453, "y": 59, "width": 315, "height": 19},
        "baseline": 72,
        "fragments": [
            {"runId": "subtitle_editor_run", "frame": {"x": 0, "y": 59, "width": 315, "height": 19}}
        ],
    }
    with session_scope() as db:
        page = db.get(WorkPage, page_id)
        scene = json.loads(page.scene_json)
        scene["nodes"].append({
            "id": "subtitle",
            "kind": "text",
            "frame": {"x": 32, "y": 59, "width": 736, "height": 20},
            "text": {
                "paragraphs": [{"runs": [{"id": "subtitle_editor_run"}]}],
                "lines": [line],
            },
        })
        page.scene_json = scene_service.canonical(scene)
        page.scene_hash = scene_service.digest(page.scene_json)
        page.editor_json = '{"version":1,"text":{"subtitle":{"align":"right"}}}'
        original_hash = page.scene_hash

    response = client.get(url)
    assert response.headers["cache-control"] == "private, no-cache"
    assert client.get(url, headers={"If-None-Match": response.headers["etag"]}).status_code == 304
    document = response.json()
    assert document["scene"]["nodes"][-1]["text"]["lines"][0]["fragments"][0]["frame"]["x"] == 453
    assert document["scene"]["nodes"][-1]["frame"] == line["frame"]
    assert document["editor"]["text"]["subtitle"]["align"] == "right"
    assert document["scene_hash"] != original_hash

    export = client.post(f"/api/v1/works/{work_id}/exports", json={"expected_revision": 1})
    assert export.status_code == 202
    with session_scope() as db:
        assert db.get(WorkPage, page_id).scene_hash == original_hash
        manifest = json.loads(db.get(PptxExport, export.json()["id"]).input_manifest_json)
        assert manifest["pages"][0]["scene_hash"] == document["scene_hash"]
        assert json.loads(manifest["pages"][0]["scene_json"]) == document["scene"]


def test_existing_export_table_migrates_without_losing_files(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///" + (tmp_path / "legacy.db").as_posix())
    Base.metadata.create_all(engine)
    metadata = MetaData()
    Table("presentations", metadata, Column("id", String(36), primary_key=True))
    legacy_columns = [
        column._copy()
        for column in PptxExport.__table__.columns
        if column.name != "work_id"
    ]
    legacy = Table("pptx_exports_legacy", metadata, *legacy_columns)
    with engine.begin() as connection:
        connection.execute(CreateTable(legacy))
        values = {}
        for column in legacy.columns:
            if column.name == "id":
                values[column.name] = "legacy-export"
            elif column.name == "presentation_id":
                values[column.name] = "legacy-presentation"
            elif column.name in {"request_hash", "source_hash"}:
                values[column.name] = "a" * 64
            elif column.name == "input_manifest_json":
                values[column.name] = '{"pages": []}'
            elif column.name == "status":
                values[column.name] = "SUCCEEDED"
            elif column.name == "attempt":
                values[column.name] = 1
            elif column.name == "download_filename":
                values[column.name] = "existing.pptx"
            elif column.name == "report_json":
                values[column.name] = "{}"
            elif column.type.python_type is str:
                values[column.name] = "legacy"
            elif column.type.python_type is int:
                values[column.name] = 1
            elif column.type.python_type.__name__ == "datetime":
                values[column.name] = utcnow()
        connection.execute(insert(legacy).values(**values))
        connection.exec_driver_sql("DROP TABLE pptx_exports")
        connection.exec_driver_sql("ALTER TABLE pptx_exports_legacy RENAME TO pptx_exports")

    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "SessionLocal", sessionmaker(bind=engine, expire_on_commit=False))
    database._upgrade_existing_schema()

    columns = {column["name"]: column for column in inspect(engine).get_columns("pptx_exports")}
    assert columns["presentation_id"]["nullable"] is True
    assert columns["work_id"]["nullable"] is True
    with engine.connect() as connection:
        row = connection.exec_driver_sql(
            "SELECT presentation_id, output_relative_path, download_filename FROM pptx_exports WHERE id='legacy-export'"
        ).one()
    assert row == ("legacy-presentation", "legacy", "existing.pptx")
    engine.dispose()
