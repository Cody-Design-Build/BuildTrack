export function httpsOrigin(value: string | undefined) {
  if (
    !value ||
    !value.startsWith("https://") ||
    new URL(value).origin !== value
  )
    throw Error("Expected an explicit HTTPS origin without a trailing slash");
  return value;
}
