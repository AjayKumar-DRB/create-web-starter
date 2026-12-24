"""Error taxonomy and canonical JSON error envelope matching TS runtime byte-for-byte."""

from __future__ import annotations

from typing import Any

from ..contracts import AiErrorCode
from ..crypto import ByokCryptoError

_BYOK_STATUS_BY_CODE: dict[str, int] = {
    "BYOK_DECRYPTION_FAILED": 500,
    "BYOK_KEY_INACTIVE": 422,
    "BYOK_INVALID_KEY": 422,
    "BYOK_KEY_DELETED": 422,
    "PROVIDER_NOT_CONFIGURED": 422,
    "SERVICE_UNAVAILABLE": 503,
}


class AiServiceError(Exception):
    def __init__(
        self,
        status_code: int,
        code: AiErrorCode,
        message: str,
        retryable: bool = False,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.retryable = retryable


def map_error_to_envelope(err: BaseException, request_id: str) -> tuple[int, dict[str, Any]]:
    if isinstance(err, AiServiceError):
        return (
            err.status_code,
            {
                "error": {
                    "code": err.code,
                    "message": err.message,
                    "requestId": request_id,
                    "retryable": err.retryable,
                }
            },
        )
    if isinstance(err, ByokCryptoError):
        status = _BYOK_STATUS_BY_CODE.get(err.code, 500)
        return (
            status,
            {
                "error": {
                    "code": err.code,
                    "message": err.message,
                    "requestId": request_id,
                    "retryable": err.retryable,
                }
            },
        )
    return (
        500,
        {
            "error": {
                "code": "SERVICE_UNAVAILABLE",
                "message": "Internal AI service error",
                "requestId": request_id,
                "retryable": False,
            }
        },
    )
