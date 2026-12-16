export class GatewayError extends Error {
  constructor(status, type, message) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.type = type;
  }
}

export function anthropicErrorBody(type, message) {
  return { type: 'error', error: { type, message } };
}

export function anthropicErrorTypeForStatus(status) {
  switch (status) {
    case 400:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 404:
      return 'not_found_error';
    case 413:
      return 'request_too_large';
    case 429:
      return 'rate_limit_error';
    case 529:
      return 'overloaded_error';
    default:
      return status >= 500 ? 'api_error' : 'invalid_request_error';
  }
}
