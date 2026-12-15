import * as React from 'react'
import { useSpinDelay } from 'spin-delay'
import { cn } from '#app/utils/misc.tsx'
import { Button, type ButtonProps } from './button.tsx'
import { Icon } from './icon.tsx'
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from './tooltip.tsx'

export const StatusButton = React.forwardRef<
	HTMLButtonElement,
	ButtonProps & {
		status: 'pending' | 'success' | 'error' | 'idle'
		message?: string | null
		spinDelay?: Parameters<typeof useSpinDelay>[1]
	}
>(
	(
		{ message, status, className, children, spinDelay, size, ...props },
		ref,
	) => {
		const delayedPending = useSpinDelay(status === 'pending', {
			delay: 400,
			minDuration: 300,
			...spinDelay,
		})
		const companion = {
			pending: delayedPending ? (
				<div className="inline-flex h-6 w-6 items-center justify-center">
					<Icon name="update" className="animate-spin" />
				</div>
			) : null,
			success: (
				<div className="inline-flex h-6 w-6 items-center justify-center">
					<Icon name="check" />
				</div>
			),
			error: (
				<div className="bg-destructive inline-flex h-6 w-6 items-center justify-center rounded-full">
					<Icon name="cross-1" className="text-destructive-foreground" />
				</div>
			),
			idle: null,
		}[status]

		return (
			<Button
				ref={ref}
				size={size}
				className={cn('relative flex justify-center gap-4', className)}
				{...props}
			>
				<div
					className={cn(
						'inline-flex items-center gap-2',
						size === 'icon' && companion && 'opacity-0',
					)}
				>
					{children}
				</div>
				<div
					className={cn(
						'h-6 w-6 shrink-0',
						size === 'icon' && 'absolute inset-0 m-auto',
					)}
					aria-hidden={companion ? undefined : true}
				>
					{message && companion ? (
						<TooltipProvider>
							<Tooltip>
								<TooltipTrigger>{companion}</TooltipTrigger>
								<TooltipContent>{message}</TooltipContent>
							</Tooltip>
						</TooltipProvider>
					) : (
						companion
					)}
				</div>
			</Button>
		)
	},
)
StatusButton.displayName = 'Button'
