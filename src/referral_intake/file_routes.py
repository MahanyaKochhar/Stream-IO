"""File endpoints for the local Agent Server."""

from filecmp import cmp
from pathlib import Path
from tempfile import NamedTemporaryFile

from starlette.applications import Starlette
from starlette.requests import ClientDisconnect, Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route

from referral_intake.workspace import SOURCE_PDF, WORKSPACE_ROOT, thread_directory

MAX_PDF_BYTES = 15 * 1024 * 1024
NO_CACHE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


def file_at(root: Path, relative: str) -> Path | None:
    path = root / relative
    if path.is_file() and path.resolve() == path and path.is_relative_to(root):
        return path
    return None


async def source_pdf(request: Request) -> Response:
    try:
        root = thread_directory(
            WORKSPACE_ROOT,
            request.path_params["thread_id"],
            create=request.method == "PUT",
        )
    except ValueError:
        return JSONResponse({"error": "Invalid referral."}, status_code=400)

    if request.method == "GET":
        pdf = file_at(root, SOURCE_PDF)
        if pdf is None:
            return Response("Source PDF is unavailable.", status_code=404)
        return FileResponse(pdf, media_type="application/pdf", headers=NO_CACHE)

    if request.headers.get("content-type", "").split(";", 1)[0] != "application/pdf":
        return JSONResponse({"error": "Only PDF files are supported."}, status_code=415)

    target = root / SOURCE_PDF
    with NamedTemporaryFile(dir=root, prefix=".upload-", delete=False) as handle:
        staged = Path(handle.name)
        try:
            size = 0
            signature = b""
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_PDF_BYTES:
                    return JSONResponse(
                        {"error": "The PDF must be 15 MB or smaller."}, status_code=413
                    )
                if len(signature) < 5:
                    signature += chunk[: 5 - len(signature)]
                handle.write(chunk)
            if signature != b"%PDF-":
                return JSONResponse({"error": "Invalid PDF."}, status_code=415)
            handle.close()
            try:
                target.hardlink_to(staged)
            except FileExistsError:
                existing = file_at(root, SOURCE_PDF)
                if existing is None or not cmp(staged, existing, shallow=False):
                    return JSONResponse(
                        {"error": "This referral already has a different source PDF."},
                        status_code=409,
                    )
            return JSONResponse({"path": str(target), "size": size}, headers=NO_CACHE)
        except ClientDisconnect:
            return Response(status_code=400)
        finally:
            staged.unlink(missing_ok=True)


def referral_files(request: Request) -> Response:
    thread_id = request.path_params["thread_id"]
    try:
        root = thread_directory(WORKSPACE_ROOT, thread_id, create=False)
    except ValueError:
        return JSONResponse({"error": "Invalid referral."}, status_code=400)

    paths = []
    resources = root / "resources"
    if resources.is_dir() and resources.resolve() == resources:
        for candidate in sorted(resources.glob("*.json")):
            relative = f"resources/{candidate.name}"
            if not candidate.name.startswith(".") and file_at(root, relative):
                paths.append(relative)

    requested = request.query_params.get("path")
    if requested is None:
        return JSONResponse(
            [{"path": path, "name": Path(path).name} for path in paths],
            headers=NO_CACHE,
        )

    path = file_at(root, requested) if requested in paths else None
    if path is None:
        return Response("File unavailable.", status_code=404)
    return FileResponse(
        path, filename=path.name, media_type="application/json", headers=NO_CACHE
    )


app = Starlette(
    routes=[
        Route("/stream/referrals/{thread_id}/pdf", source_pdf, methods=["GET", "PUT"]),
        Route("/stream/referrals/{thread_id}/files", referral_files),
    ]
)
