"""Explicit startup for the FastAPI microservice."""
import os

import uvicorn
from dotenv import load_dotenv


def main() -> None:
    load_dotenv()
    host = os.getenv("API_HOST", "0.0.0.0")
    port = int(os.getenv("API_PORT", "8000"))
    # Bound graceful shutdown: long-lived SSE streams never finish on their own,
    # so without this uvicorn waits on them and `systemctl restart` hangs until
    # systemd's TimeoutStopSec SIGKILLs the process.
    uvicorn.run("api.main:app", host=host, port=port, reload=False, timeout_graceful_shutdown=10)


if __name__ == "__main__":
    main()
