import React from "react";

export function MarketMindMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="2"
        width="24"
        height="24"
        rx="5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M7.5 19.5V11.5L11.5 15.5L15.5 9.5L20.5 14.5V19.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="15.5" cy="9.5" r="2" fill="#A8C987" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}
