import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'outline' | 'secondary' | 'danger';
  size?: 'sm' | 'md';
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  style,
  children,
  ...props
}: ButtonProps) {
  const variantStyles: Record<NonNullable<ButtonProps['variant']>, React.CSSProperties> = {
    primary: {
      backgroundColor: 'var(--ds-button-bg)',
      color: 'var(--ds-button-fg)',
      borderColor: 'var(--ds-button-border)',
    },
    outline: {
      backgroundColor: 'var(--ds-color-card)',
      color: 'var(--ds-color-foreground)',
      borderColor: 'var(--ds-color-border)',
    },
    secondary: {
      backgroundColor: 'var(--ds-color-secondary)',
      color: 'var(--ds-color-secondary-foreground)',
      borderColor: 'transparent',
    },
    danger: {
      backgroundColor: 'var(--ds-color-error)',
      color: 'var(--ds-color-error-foreground)',
      borderColor: 'var(--ds-color-error)',
    },
  };

  const sizes = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
  };

  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-2 border font-medium transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50 cursor-pointer',
        sizes[size],
        className
      )}
      style={{
        borderRadius: 'var(--ds-radius-button)',
        ...variantStyles[variant],
        ...style,
      }}
      {...props}
    >
      {children}
    </button>
  );
}

export function Card({
  children,
  className,
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={cn('border', className)}
      style={{
        backgroundColor: 'var(--ds-card-bg)',
        borderColor: 'var(--ds-card-border)',
        borderRadius: 'var(--ds-radius-card)',
        boxShadow: 'var(--ds-card-shadow)',
        padding: 'calc(var(--ds-space-unit) * 5)',
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function Input({ className, style, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full border text-sm text-foreground placeholder:opacity-50 focus:outline-none focus:ring-2 focus:ring-primary',
        className
      )}
      style={{
        backgroundColor: 'var(--ds-input-bg)',
        borderColor: 'var(--ds-input-border)',
        borderRadius: 'var(--ds-radius-input)',
        padding: 'calc(var(--ds-space-unit) * 2) calc(var(--ds-space-unit) * 3)',
        ...style,
      }}
      {...props}
    />
  );
}

export function Badge({
  children,
  variant = 'secondary',
  className,
}: {
  children: ReactNode;
  variant?: 'secondary' | 'muted' | 'success' | 'warning' | 'error';
  className?: string;
}) {
  const variantStyles: Record<
    NonNullable<Parameters<typeof Badge>[0]['variant']>,
    React.CSSProperties
  > = {
    secondary: {
      backgroundColor: 'var(--ds-color-secondary)',
      color: 'var(--ds-color-secondary-foreground)',
    },
    muted: {
      backgroundColor: 'var(--ds-color-muted)',
      color: 'var(--ds-color-foreground)',
    },
    success: {
      backgroundColor: 'var(--ds-color-success)',
      color: 'var(--ds-color-success-foreground)',
    },
    warning: {
      backgroundColor: 'var(--ds-color-warning)',
      color: 'var(--ds-color-warning-foreground)',
    },
    error: {
      backgroundColor: 'var(--ds-color-error)',
      color: 'var(--ds-color-error-foreground)',
    },
  };

  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-xs',
        className
      )}
      style={variantStyles[variant]}
    >
      {children}
    </span>
  );
}
