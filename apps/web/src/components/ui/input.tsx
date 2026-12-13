import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={twMerge(
        clsx(
          "w-full rounded-lg border px-3 py-2 text-sm outline-none transition-opacity placeholder:opacity-60 focus:opacity-100",
          className,
        ),
      )}
      style={{
        background: "var(--surface-strong)",
        borderColor: "var(--border)",
        color: "var(--fg)",
      }}
      {...props}
    />
  );
}
