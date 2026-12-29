export function isOfficialId(id: unknown): id is string {
  return typeof id === "string" && /^official\.[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}

// The native verifier supplies this flag only after checking the package signature.
export function trustedRecord(rec: { id: string; verifiedOfficial: boolean }) {
  return isOfficialId(rec.id) && rec.verifiedOfficial === true;
}
