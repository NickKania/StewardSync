// Format driver name to "F. Name" format
// Examples:
//   "John Smith" → "J. Smith"
//   "Jane Doe" → "J. Doe"
//   "Robert Johnson Jr" → "R. Johnson Jr"
//   "María García López" → "M. García López"
export function formatDriverName(driverName: string): string {
  if (!driverName || driverName.trim().length === 0) {
    return driverName;
  }

  const trimmed = driverName.trim();
  const parts = trimmed.split(/\s+/);

  if (parts.length === 1) {
    return parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  }

  const firstInitial = parts[0].charAt(0).toUpperCase();
  const restOfName = parts.slice(1).join(' ');

  return `${firstInitial}. ${restOfName}`;
}

export function getDriverDisplayName(
  driver: { driverName: string; officialName?: string },
  user?: { officialName?: string }
): string {
  if (user?.officialName) {
    return user.officialName;
  }
  if (driver.officialName) {
    return driver.officialName;
  }
  return driver.driverName;
}
