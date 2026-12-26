"""Canonical AgentSam error vocabulary and typed exception hierarchy."""
from .vocabulary import ERROR_REASON_ALIASES, ERROR_REASON_POLICY, ERROR_SCHEMA_VERSION, error_policy, normalize_error_reason
from .codes import (
    AgentSamError,
    ErrorCode,
    from_error_detail,
    CancelledError,
    UnknownError,
    InvalidArgumentError,
    DeadlineExceededError,
    NotFoundError,
    AlreadyExistsError,
    PermissionDeniedError,
    ResourceExhaustedError,
    FailedPreconditionError,
    AbortedError,
    OutOfRangeError,
    UnimplementedError,
    InternalError,
    UnavailableError,
    DataLossError,
    UnauthenticatedError,
)

__all__ = [
    "ERROR_REASON_ALIASES", "ERROR_REASON_POLICY", "ERROR_SCHEMA_VERSION", "error_policy", "normalize_error_reason",
    "AgentSamError", "ErrorCode", "from_error_detail",
    "CancelledError", "UnknownError", "InvalidArgumentError", "DeadlineExceededError",
    "NotFoundError", "AlreadyExistsError", "PermissionDeniedError", "ResourceExhaustedError",
    "FailedPreconditionError", "AbortedError", "OutOfRangeError", "UnimplementedError",
    "InternalError", "UnavailableError", "DataLossError", "UnauthenticatedError",
]
