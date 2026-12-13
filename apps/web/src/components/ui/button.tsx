import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

type Variant = "primary" | "secondary" | "danger" | "ghost";

const variants: Record<Variant, string> = {
  primary: "text-white border-transparent",
  secondary: "",
  danger: "text-white border-transparent",
  ghost: "bg-transparent border-transparent hover:opacity-80",
};

const variantStyle: Record<Variant, React.CSSProperties> = {
  primary: { background: "var(--accent)" },
  secondary: { background: "var(--surface-strong)", borderColor: "var(--border)" },
  danger: { background: "var(--danger)" },
  ghost: {},
};

export function Button({
  variant = "primary",
  className,
  style,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      className={twMerge(
        clsx(
          "inline-flex items-center justify-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50",
          variants[variant],
          className,
        ),
      )}
      style={{ ...variantStyle[variant], ...style }}
      {...props}
    />
  );
}
