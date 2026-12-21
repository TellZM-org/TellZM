"use client";

import { useEffect, useState } from "react";

const QUIET = 4;

type TotpQrProps = {
  otpauthUri: string;
  label: string;
};

export function TotpQr({ otpauthUri, label }: TotpQrProps) {
  const [cells, setCells] = useState<boolean[][] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const mod = await import("qrcode-generator");
      const factory = mod.default ?? mod;
      const qr = factory(0, "M");
      qr.addData(otpauthUri);
      qr.make();
      const n = qr.getModuleCount();
      const matrix: boolean[][] = [];
      for (let r = 0; r < n; r += 1) {
        const row: boolean[] = [];
        for (let c = 0; c < n; c += 1) row.push(qr.isDark(r, c));
        matrix.push(row);
      }
      if (!cancelled) setCells(matrix);
    })();
    return () => {
      cancelled = true;
    };
  }, [otpauthUri]);

  if (!cells) {
    return <div className="h-48 w-48 bg-white rounded-md animate-pulse" aria-hidden="true" />;
  }

  const n = cells.length;
  const size = n + QUIET * 2;

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="h-48 w-48 rounded-md border border-border bg-white"
    >
      <rect width={size} height={size} fill="#ffffff" />
      {cells.map((row, r) =>
        row.map((dark, c) =>
          dark ? (
            <rect key={`${r}-${c}`} x={c + QUIET} y={r + QUIET} width={1} height={1} fill="#0F0F0F" />
          ) : null,
        ),
      )}
    </svg>
  );
}
