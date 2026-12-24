import type { ReactNode } from 'react';

type AlertVariant = 'error' | 'success' | 'warning' | 'info';

interface AlertProps {
  variant: AlertVariant;
  children: ReactNode;
  className?: string;
}

const VARIANT_CLASSES: Record<AlertVariant, string> = {
  error: 'border-[#f5c2c0] border-l-[#9e221b] bg-[#fdecec] text-[#7a1914]',
  success: 'border-[#b5dec9] border-l-brand bg-brand-soft text-[#0a4931]',
  warning: 'border-[#f2d58b] border-l-[#9a6000] bg-[#fff6df] text-[#6d4300]',
  info: 'border-[#bfd5f2] border-l-[#1d4487] bg-[#edf4fc] text-[#164075]',
};

export function Alert({ variant, children, className = '' }: AlertProps) {
  const role = variant === 'error' || variant === 'warning' ? 'alert' : 'status';
  return (
    <div
      role={role}
      className={`rounded-lg border border-l-4 px-4 py-3 text-sm leading-relaxed ${VARIANT_CLASSES[variant]} ${className}`}
    >
      {children}
    </div>
  );
}
