import { memo, useEffect, useState } from "react";

/**
 * Renders a crisp, scannable QR code as a safe inline SVG data URI.
 * Dynamically imports `qrcode` so mobile & main initial bundles pay 0 bytes until needed.
 */
export const QrCodeSvg = memo(function QrCodeSvg({
  value,
  size = 176,
  alt = "Código QR",
}: {
  value: string;
  size?: number;
  alt?: string;
}) {
  const [dataUri, setDataUri] = useState<string>("");

  useEffect(() => {
    let active = true;
    void import("qrcode")
      .then((mod) => {
        const QRCode = mod.default ?? mod;
        return QRCode.toString(value, {
          type: "svg",
          margin: 1,
          width: size,
          color: {
            dark: "#18181b",
            light: "#ffffff",
          },
        });
      })
      .then((svg) => {
        if (!active) return;
        setDataUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (active) setDataUri("");
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUri) {
    return (
      <div
        style={{
          width: size,
          height: size,
          borderRadius: 10,
          background: "#ffffff",
          border: "1px solid var(--hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 11,
          color: "var(--ink-3)",
        }}
      >
        Generando QR…
      </div>
    );
  }

  return (
    <img
      src={dataUri}
      width={size}
      height={size}
      alt={alt}
      decoding="async"
      style={{
        display: "block",
        borderRadius: 10,
        border: "1px solid var(--hairline)",
        background: "#ffffff",
      }}
    />
  );
});
