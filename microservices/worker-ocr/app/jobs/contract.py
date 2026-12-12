"""Constants of the Backend <-> Worker OCR contract.

Reference: docs/AI/workflow/contrat-backend-worker-ocr.md. The backend holds the same
values in backend/src/modules/scan/domain/rules/OcrContract.ts: changing one here is
a contract change, to be made on both sides. Stream names and worker tuning are not
contract terms, they live in the configuration (app/core/config.py).
"""

# Carried by every message and file. A reader refuses any other value.
SCHEMA_VERSION = 1

# Every stream entry holds this single field, with the JSON message (contract §3).
PAYLOAD_FIELD = "payload"

# The backend does not parse a larger document; neither does the worker.
MESSAGE_MAX_BYTES = 16_384

# Shared volume layout (contract §4), relative to the root of the volume:
# jobs/<job_id>/input.<ext> is written by the backend, jobs/<job_id>/result.json by
# the worker (under the temporary name first, then renamed).
JOBS_DIRECTORY = "jobs"
IMAGE_BASENAME = "input"
RESULT_FILENAME = "result.json"
RESULT_TEMP_FILENAME = "result.json.tmp"

# Image formats the backend hands over, with the extension of the file it writes.
IMAGE_EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}

# A lower-case UUID: the folder name is the same on every filesystem.
JOB_ID_PATTERN = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"

# Bounds of the text read off the card, and of the worker's own messages.
CARD_NAME_MAX_LENGTH = 100
SET_CODE_MAX_LENGTH = 20
SET_NUMBER_MAX_LENGTH = 20
RARITY_MAX_LENGTH = 50
MODEL_VERSION_MAX_LENGTH = 64
ERROR_MESSAGE_MAX_LENGTH = 200
IMAGE_PATH_MAX_LENGTH = 200

# Upper bound of a plausible inference time: one hour.
PROCESSING_MS_MAX = 3_600_000
