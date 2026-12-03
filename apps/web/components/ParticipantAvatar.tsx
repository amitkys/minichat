"use client";

import {
  Cloud,
  Coffee,
  Feather,
  Flame,
  Flower2,
  Heart,
  Leaf,
  Moon,
  Smile,
  Sparkles,
  Star,
  Sun,
} from "lucide-react";

interface ParticipantAvatarProps {
  name: string;
  color: string;
  icon: string;
  size?: "xs" | "sm" | "md";
  online?: boolean;
  showStatusDot?: boolean;
}

const SIZE_CLASSES = {
  xs: "h-6 w-6",
  sm: "h-7 w-7",
  md: "h-8 w-8",
};

const ICON_CLASSES = {
  xs: "h-3 w-3",
  sm: "h-3.5 w-3.5",
  md: "h-4 w-4",
};

function renderIcon(icon: string, className: string) {
  switch (icon) {
    case "sun":
      return <Sun className={className} />;
    case "sparkles":
      return <Sparkles className={className} />;
    case "star":
      return <Star className={className} />;
    case "moon":
      return <Moon className={className} />;
    case "cloud":
      return <Cloud className={className} />;
    case "heart":
      return <Heart className={className} />;
    case "leaf":
      return <Leaf className={className} />;
    case "flower":
      return <Flower2 className={className} />;
    case "smile":
      return <Smile className={className} />;
    case "coffee":
      return <Coffee className={className} />;
    case "feather":
      return <Feather className={className} />;
    case "flame":
      return <Flame className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

export function ParticipantAvatar({
  name,
  color,
  icon,
  size = "sm",
  online,
  showStatusDot = false,
}: ParticipantAvatarProps) {
  return (
    <div
      title={name}
      style={{ backgroundColor: color }}
      className={`relative inline-flex items-center justify-center rounded-full text-white ring-2 ring-zinc-950 shrink-0 ${SIZE_CLASSES[size]}`}
    >
      {renderIcon(icon, ICON_CLASSES[size])}
      {showStatusDot && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-950 ${
            online ? "bg-emerald-400" : "bg-zinc-600"
          }`}
        />
      )}
    </div>
  );
}

