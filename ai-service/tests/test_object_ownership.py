"""Security regression tests — Check 2: object-level authorization (BOLA)."""
import asyncio

import pytest
from fastapi import HTTPException

import app.main as main
from app.services.job_manager import JobManager


def make_manager(tmp_path, monkeypatch):
    manager = JobManager(storage_dir=str(tmp_path))
    monkeypatch.setattr(main, "job_manager", manager)
    return manager


def create(manager, job_id, owner_id):
    return asyncio.run(manager.create_job(
        job_id=job_id,
        job_type="video",
        input_file=None,
        params={},
        owner_id=owner_id,
    ))


def test_owner_can_read_own_job(tmp_path, monkeypatch):
    manager = make_manager(tmp_path, monkeypatch)
    create(manager, "job-a", "user-a")
    job = asyncio.run(main.authorize_job_access("job-a", "user-a"))
    assert job.job_id == "job-a"


def test_user_cannot_read_another_users_job(tmp_path, monkeypatch):
    manager = make_manager(tmp_path, monkeypatch)
    create(manager, "job-b", "user-b")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(main.authorize_job_access("job-b", "user-a"))
    # 404 instead of 403 avoids disclosing that the other user's ID exists.
    assert exc.value.status_code == 404


def test_user_cannot_cancel_or_download_another_users_job(tmp_path, monkeypatch):
    manager = make_manager(tmp_path, monkeypatch)
    create(manager, "job-b", "user-b")
    for operation in (main.cancel_job, main.get_job_result):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(operation("job-b", _=True, x_user_id="user-a"))
        assert exc.value.status_code == 404


def test_missing_user_identity_is_unauthorized(tmp_path, monkeypatch):
    manager = make_manager(tmp_path, monkeypatch)
    create(manager, "job-a", "user-a")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(main.authorize_job_access("job-a", None))
    assert exc.value.status_code == 401


def test_legacy_job_without_owner_is_denied(tmp_path, monkeypatch):
    manager = make_manager(tmp_path, monkeypatch)
    create(manager, "job-a", "user-a")
    manager.jobs["job-a"].pop("owner_id")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(main.authorize_job_access("job-a", "user-a"))
    assert exc.value.status_code == 404
