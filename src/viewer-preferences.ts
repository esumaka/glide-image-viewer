export interface PreferenceStorage {
  read(): string | null;
  write(value: string): void;
}

export interface ViewerPreferences {
  readonly delay: number;
  readonly loop: boolean;
  readonly random: boolean;
  readonly extensionOpen?: boolean;
}

export function loadViewerPreferences(
  storage?: PreferenceStorage,
): ViewerPreferences {
  let stored: Partial<ViewerPreferences> = {};
  try {
    const value: unknown = JSON.parse(storage?.read() ?? "null");
    if (value && typeof value === "object") stored = value;
  } catch {
    // Unavailable or invalid browser storage leaves browsing usable.
  }
  return {
    delay:
      typeof stored.delay === "number" &&
      Number.isInteger(stored.delay) &&
      stored.delay >= 1 &&
      stored.delay <= 60
        ? stored.delay
        : 5,
    loop: typeof stored.loop === "boolean" ? stored.loop : false,
    random: typeof stored.random === "boolean" ? stored.random : false,
    extensionOpen:
      typeof stored.extensionOpen === "boolean"
        ? stored.extensionOpen
        : undefined,
  };
}

export function saveViewerPreferences(
  storage: PreferenceStorage | undefined,
  preferences: ViewerPreferences,
) {
  try {
    storage?.write(JSON.stringify(preferences));
  } catch {
    // A failed preference write must not interrupt the active viewer session.
  }
}
