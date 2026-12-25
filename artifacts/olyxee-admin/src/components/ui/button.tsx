import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-0 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0" +
" hover-elevate active-elevate-2",
  {
    variants: {
      variant: {
        default:
           "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100 border border-zinc-300 dark:border-zinc-600 shadow-sm hover:bg-zinc-200 dark:hover:bg-zinc-700",
        destructive:
          "bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100 border border-transparent shadow-sm hover:bg-zinc-200 dark:hover:bg-zinc-700",
        outline:
          // Sits on whatever surface it's placed on, thin border, faint lift
          "border border-zinc-300 dark:border-zinc-600 bg-background text-foreground shadow-none hover:bg-muted",
        secondary:
          // Soft grey fill, gentle lift
          "border border-transparent bg-secondary text-secondary-foreground shadow-none hover:bg-secondary/80",
        ghost: "border border-transparent hover:bg-accent",
        link: "text-foreground underline-offset-4 hover:underline",
      },
      size: {
        // @replit changed sizes
        default: "min-h-11 sm:min-h-9 rounded-lg px-3.5 py-1.5",
        sm: "min-h-10 sm:min-h-8 rounded-lg px-3 text-xs",
        lg: "min-h-11 rounded-xl px-5",
        icon: "h-11 w-11 sm:h-9 sm:w-9 rounded-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
