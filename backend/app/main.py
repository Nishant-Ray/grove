from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .accounts import router
from .hosts import router as hosts_router
from .pilot_jobs import router as pilot_jobs_router
from .jobs import router as jobs_router
from .messages import router as messages_router
from .reviews import router as reviews_router
from .quotes import router as quotes_router
from .marketplace import router as marketplace_router
from .notifications import router as notifications_router
from .payments import router as payments_router

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
app = FastAPI(title="Grove API")
app.include_router(router)
app.include_router(messages_router)  # before jobs: /{job_id}/messages vs /{job_id}/{action}
app.include_router(reviews_router)  # before jobs: /{job_id}/review vs /{job_id}/{action}
app.include_router(pilot_jobs_router)
app.include_router(jobs_router)
app.include_router(quotes_router)
app.include_router(marketplace_router)
app.include_router(notifications_router)
app.include_router(payments_router)
app.include_router(hosts_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError):
    # Validation errors may include submitted passwords in their input field.
    return JSONResponse({"detail": "Please check the entries and try again."}, status_code=422)


@app.middleware("http")
async def protect_account_requests(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        # Browser cross-origin forms cannot attach this header. The API uses
        # a same-origin proxy and does not grant cross-origin CORS access.
        # Stripe's webhook authenticates with its signature instead (exact path only).
        if (request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path != "/api/stripe/webhook"
                and request.headers.get("X-Grove-Request") != "1"):
            return JSONResponse({"detail": "Missing request header."}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "private, no-store"
        return response
    return await call_next(request)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
