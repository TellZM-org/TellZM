"use client";

type BadgeVariant = "default" | "success" | "warning" | "danger" | "info" | "accent";

const variantClasses: Record<BadgeVariant, string> = {
  default: "bg-surface-2 text-text-muted",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/15 text-danger",
  info: "bg-info/15 text-info",
  accent: "bg-accent/15 text-accent",
};

type BadgeProps = {
  variant?: BadgeVariant;
  children: React.ReactNode;
  className?: string;
};

export function Badge({ variant = "default", children, className = "" }: BadgeProps) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${variantClasses[variant]} ${className}`}>
      {children}
    </span>
  );
}
