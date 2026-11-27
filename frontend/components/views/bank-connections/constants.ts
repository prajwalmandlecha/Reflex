export const sourceTypeLabel: Record<string, string> = {
  native_mcp: 'Native MCP',
  openapi: 'OpenAPI Virtualized',
  manual: 'Manual',
};

export const authTypeLabel: Record<string, string> = {
  none: 'Public',
  bearer: 'Bearer',
  api_key: 'API Key',
  basic: 'Basic',
  header: 'Custom Header',
};

// Built-in sensitive keys always scrubbed by the gateway (case-insensitive, recursive).
export const BUILTIN_SENSITIVE_KEYS = [
  'bearer_token',
  'token',
  'access_token',
  'refresh_token',
  'password',
  'passwd',
  'secret',
  'api_key',
  'apikey',
  'authorization',
  'private_key',
  'client_secret',
  'credential',
  'credentials',
  'account_number',
  'account_num',
  'account_no',
  'routing_number',
  'routing_num',
  'card_number',
  'card_num',
  'cvv',
  'cvc',
  'pin',
  'iban',
  'bic',
  'swift',
  'swift_code',
  'ssn',
  'social_security',
  'tax_id',
  'tin',
  'date_of_birth',
  'dob',
  'email',
  'phone',
  'phone_number',
  'address',
  'customer_name',
  'full_name',
] as const;

export const BUILTIN_SENSITIVE_SET = new Set<string>(BUILTIN_SENSITIVE_KEYS);

export function slugifyName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function methodColor(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20';
    case 'POST':
      return 'bg-accent/10 text-accent border border-accent/25';
    case 'DELETE':
      return 'bg-rose-500/10 text-rose-400 border border-rose-500/20';
    case 'PUT':
    case 'PATCH':
      return 'bg-amber-500/10 text-amber-400 border border-amber-500/20';
    default:
      return 'border border-white/[0.08] bg-white/[0.04] text-ink-secondary';
  }
}

export function sameKeyList(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}
