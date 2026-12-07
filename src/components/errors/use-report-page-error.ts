"use client";

import { useEffect, useRef } from "react";

const MAX_MESSAGE_LENGTH = 300;

export function useReportPageError(error: unknown) {
  const lastReported = useRef<{ error: unknown } | null>(null);

  useEffect(() => {
    if (lastReported.current && Object.is(lastReported.current.error, error)) return;
    lastReported.current = { error };

    const message = error instanceof Error ? error.message : String(error);
    const digest =
      error instanceof Error && "digest" in error && typeof error.digest === "string"
        ? error.digest
        : undefined;
    const body = JSON.stringify({
      message: message.slice(0, MAX_MESSAGE_LENGTH),
      url: window.location.href,
      ...(digest ? { digest } : {}),
    });

    void fetch("/api/errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }).catch(() => {
      // Reporting is best-effort. Keep the recovery screen usable if it fails.
    });
  }, [error]);
}
