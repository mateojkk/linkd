"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

/** QR code for a payment link or Stellar address. */
export default function QrCode({
  value,
  size = 180,
  alt = "QR code",
}: {
  value: string;
  size?: number;
  alt?: string;
}) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(value, { width: size * 2, margin: 1 })
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [value, size]);
  if (!src) return null;
  return <img src={src} alt={alt} width={size} height={size} style={{ display: "block" }} />;
}
