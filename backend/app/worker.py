"""Runs one tool job. Executed in a separate worker process (MuPDF is not thread-safe, and heavy jobs
like OCR shouldn't block the web server)."""
from __future__ import annotations

import logging
import traceback
from pathlib import Path

from . import tools  # noqa: F401  (registers all tools in the worker process)
from .core import TOOLS, Ctx, ToolError

log = logging.getLogger("foldly.worker")


def execute(tool_id: str, paths: list[str], opts: dict, out_dir: str, file_names: list[str]) -> dict:
    ctx = Ctx(out_dir=Path(out_dir), file_names=file_names)
    try:
        TOOLS[tool_id].func(ctx, [Path(p) for p in paths], opts)
    except ToolError:
        raise
    except Exception as e:
        log.error("Tool %s failed: %s\n%s", tool_id, e, traceback.format_exc())
        msg = str(e).lower()
        if "password" in msg or "encrypt" in msg:
            raise ToolError("This PDF is password-protected. Enter its password and try again.")
        raise ToolError("Something went wrong while processing this file. It may be damaged. Try Repair PDF first.")
    return {"outputs": [(str(o.path), o.name) for o in ctx.outputs], "summary": ctx.summary, "notes": ctx.notes}
