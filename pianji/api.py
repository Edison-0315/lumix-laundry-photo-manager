"""Shared bridge response envelope, re-exported by bridge for compatibility."""
from functools import wraps
import logging


class PathNotGranted(ValueError):
    pass


def api(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return {'ok': True, 'data': fn(*args, **kwargs)}
        except Exception as error:
            logging.info('API %s failed: %s', fn.__name__, error)
            return {'ok': False, 'error': {'code': 'PATH_NOT_GRANTED' if isinstance(error, PathNotGranted) else 'OPERATION_FAILED', 'message': str(error)}}
    return wrapper
