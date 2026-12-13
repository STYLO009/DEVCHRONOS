export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={`glass p-5 ${className ?? ""}`} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={`text-base font-semibold ${className ?? ""}`} {...props} />;
}

export function CardDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={`mt-1 text-sm muted ${className ?? ""}`} {...props} />;
}
