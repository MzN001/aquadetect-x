"""Runtime configuration. Everything is overridable through environment variables."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT = BACKEND_DIR.parent
SHARED_DIR = ROOT / "shared"
if not (SHARED_DIR / "network.json").exists():     # a deployed backend ships backend/ only, with a copy
    SHARED_DIR = BACKEND_DIR / "shared"
DATA_DIR = BACKEND_DIR / "data"
CACHE_DIR = DATA_DIR / "cache"
DB_PATH = DATA_DIR / "aquadetect.db"
EVALUATION_PATH = DATA_DIR / "evaluation.json"

VERSION = "0.1.0"


def _load_dotenv() -> None:
    """Minimal .env reader (backend/.env). Existing environment variables win."""
    env = BACKEND_DIR / ".env"
    if not env.exists():
        return
    for line in env.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv()

ON_VERCEL = bool(os.environ.get("VERCEL"))              # set by Vercel in builds and in functions

if os.environ.get("AQX_DB_PATH", "").strip():           # optional: keep the session database elsewhere
    DB_PATH = Path(os.environ["AQX_DB_PATH"].strip()).expanduser()
elif ON_VERCEL:                                         # the bundle is read-only; /tmp lasts as long as the instance
    DB_PATH = Path(tempfile.gettempdir()) / "aquadetect.db"


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def env_int(name: str, default: int) -> int:
    try:
        return int(float(os.environ.get(name, default)))
    except ValueError:
        return default


# ---- simulation clock -----------------------------------------------------
TICK_MINUTES = 5
TICK_SECONDS = env_float("AQX_TICK_SECONDS", 1.0)      # real seconds per tick at speed 1
START_MINUTE = 9 * 60                                   # Monday 09:00
DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

# ---- the building (fixed: the same physical plant in every scenario) -------
BUILDING_SEED = 20261118          # roughness realisation of the "real" pipework
HISTORY_SEED = 41                 # normal-operation history used to train the detector
HISTORY_DAYS = env_int("AQX_HISTORY_DAYS", 21)    # simulated days of normal operation
HISTORY_TRAIN_DAYS = 14                            # the rest is held out to set the alarm threshold
ROUGHNESS_CV = 0.08               # plant-vs-model roughness mismatch
DIAMETER_CV = 0.015               # plant-vs-model internal-diameter mismatch
DEMAND_NODE_CV = 0.25             # per group, per tick (lognormal)
DEMAND_GLOBAL_CV = 0.05           # building-wide, per tick (lognormal)

# ---- evidence and investigation -------------------------------------------
EVIDENCE_WINDOW_TICKS = 6
INVESTIGATION_MAX_STEPS = 24
INVESTIGATION_BUDGET_MIN = 45.0
CONFIDENT_ELEMENT_P = 0.85        # confident, provided no single affordable reading is still decisive
DECISIVE_ELEMENT_P = 0.95         # confident outright
WORTHWHILE_EIG_BITS = 0.25        # a reading this informative is worth taking before stopping at 0.85
CONFIDENT_ZONE_P = 0.90
MIN_USEFUL_EIG_BITS = 0.05
MIN_USEFUL_BITS_PER_MIN = 0.02    # a reading must also earn its technician time
RESPONSE_MAX_STEPS = 24
REPAIR_HORIZON_H = 4.0
HORIZON_STEP_MIN = 30
VERIFY_TICKS = 4

# ---- agents ----------------------------------------------------------------
ENGINE = os.environ.get("AQX_ENGINE", "auto").strip().lower()      # auto | llm | policy
LLM_PROVIDER = os.environ.get("AQX_LLM_PROVIDER", "anthropic").strip().lower()
LLM_MODEL = os.environ.get("AQX_LLM_MODEL", "").strip()
PACING_MS = env_int("AQX_PACING_MS", -1)                            # -1 → default by engine
# incidents per hour a language model may run on one server (0 = no limit); a public
# deployment is capped so a shared link cannot run up the API bill
LLM_MAX_RUNS_PER_HOUR = env_int("AQX_LLM_MAX_RUNS_PER_HOUR", 10 if ON_VERCEL else 0)

# ---- hosting ----------------------------------------------------------------
# Vercel ends every request after 300 s, so there the live stream closes itself
# first and the browser reconnects straight away.
STREAM_MAX_S = env_float("AQX_STREAM_MAX_S", 240.0 if ON_VERCEL else 0.0)

# ---- embedded-energy assumption (reported, never optimised on) -------------
EMBEDDED_ENERGY_KWH_PER_M3 = env_float("AQX_EMBEDDED_KWH_PER_M3", 4.0)


def clock_label(sim_time_min: float) -> str:
    total = int(round(sim_time_min))
    day = (total // 1440) % 7
    hh, mm = (total % 1440) // 60, total % 60
    return f"{DAY_NAMES[day]} {hh:02d}:{mm:02d}"
