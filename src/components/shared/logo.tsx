export function Logo({ className = 'h-7 w-auto' }: { className?: string }) {
  return (
    <img
      src="/statloq-icon-header.png"
      alt="Stat Loq"
      draggable={false}
      className={className}
    />
  );
}
