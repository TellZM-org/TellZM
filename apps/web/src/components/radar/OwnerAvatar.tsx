"use client";

// Owner-initials avatar shared by Daily / Weekly / Monthly / Quarterly radar
// rows. Renders a 20×20 circle with the first letters of the owner's name; if
// `avatar` is present, shows the image instead. Returns null when there's no
// owner — radar rows without an owner just don't render the slot.
export function OwnerAvatar({
  name,
  avatar,
  size = 20,
}: {
  name: string | null;
  avatar: string | null;
  size?: number;
}) {
  if (!name) return null;
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const dim = `${size}px`;

  if (avatar) {
    return (
      <img
        src={avatar}
        alt={name}
        title={name}
        className="rounded-full object-cover"
        style={{ width: dim, height: dim }}
      />
    );
  }

  return (
    <span
      className="inline-flex items-center justify-center rounded-full bg-accent/20 text-accent text-[10px] font-medium"
      title={name}
      style={{ width: dim, height: dim }}
    >
      {initials}
    </span>
  );
}
