"use client";

import Avatar from "@winkfold/avatars";
import type { UserAvatarData } from "@/lib/avatar";

export default function UserAvatar({
  avatar,
  label,
  size = 32,
}: {
  avatar: UserAvatarData | null;
  label?: string | null;
  size?: number;
}) {
  const name = avatar?.name || "Alan Turing";
  const color = avatar?.color || "#F2B562";
  const radius = Math.max(8, Math.round(size * 0.26));

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: radius,
        overflow: "hidden",
        flexShrink: 0,
        lineHeight: 0,
      }}
    >
      <Avatar
        name={name}
        variant="doodles"
        colors={[color]}
        shape="squircle"
        size={size}
        interactive
        title={label || "User avatar"}
      />
    </span>
  );
}
