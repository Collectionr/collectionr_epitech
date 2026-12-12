from redis import Redis

from app.core.config import Settings

# A blocking read waits up to OCR_QUEUE_BLOCK_TIMEOUT on the server: the socket must
# outlive it, otherwise every idle read would end in a client-side timeout.
SOCKET_TIMEOUT_MARGIN_SECONDS = 5.0

# RESP2: the shape of the stream replies the worker reads (app/jobs/replies.py).
REDIS_PROTOCOL = 2


def create_redis_client(settings: Settings) -> Redis:
    """Builds the Redis OCR client. No connection is opened before the first command.

    Replies are not decoded: a job message that is not UTF-8 must reach the worker,
    which drops it, instead of failing inside every read of the stream.
    """
    return Redis.from_url(
        settings.redis_url.get_secret_value(),
        decode_responses=False,
        protocol=REDIS_PROTOCOL,
        socket_connect_timeout=settings.redis_connect_timeout,
        socket_timeout=settings.ocr_queue_block_timeout + SOCKET_TIMEOUT_MARGIN_SECONDS,
    )
