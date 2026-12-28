"use client";

import React, { useRef, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useKeyboardNavigation } from "@/lib/hooks/useKeyboardNavigation";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";

interface NavigationSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const NAV_ITEMS = [
  { href: "/", label: "Home", icon: "Home" },
  { href: "/dashboard", label: "Dashboard", icon: "LayoutDashboard" },
  { href: "/send", label: "Send Money", icon: "Send" },
  { href: "/swap", label: "Swap", icon: "ArrowRightLeft" },
  { href: "/split", label: "Smart Split", icon: "PieChart" },
  { href: "/savings", label: "Savings Goals", icon: "Target" },
  { href: "/transactions", label: "Transactions", icon: "Receipt" },
  { href: "/financial-insights", label: "Insights", icon: "TrendingUp" },
  { href: "/settings", label: "Settings", icon: "Settings" },
];

export default function NavigationSidebar({ isOpen, onClose }: NavigationSidebarProps) {
  const pathname = usePathname() ?? "";
  const firstFocusableRef = useRef<HTMLAnchorElement>(null);

  // Focus trap when sidebar is open
  const sidebarRef = useFocusTrap<HTMLElement>({
    isActive: isOpen,
    onEscape: onClose,
  });

  // Keyboard navigation: Escape to close, Arrow keys for item navigation
  useKeyboardNavigation({
    containerRef: sidebarRef,
    isActive: isOpen,
    onEscape: onClose,
    orientation: "vertical",
    selector: '[role="menuitem"]',
  });

  // Focus first element when opened
  useEffect(() => {
    if (isOpen && firstFocusableRef.current) {
      firstFocusableRef.current.focus();
    }
  }, [isOpen]);

  const handleItemClick = useCallback(() => {
    onClose();
  }, [onClose]);

  return (
    <>
      {/* Backdrop with click-to-close */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
          data-testid="sidebar-backdrop"
        />
      )}

      {/* Sidebar */}
      <nav
        ref={sidebarRef}
        className={`
          fixed top-0 left-0 h-full w-64 bg-[var(--color-bg2)] border-r border-gray-800
          transform transition-transform duration-200 ease-in-out z-50
          ${isOpen ? "translate-x-0" : "-translate-x-full"}
          lg:translate-x-0 lg:static lg:h-auto
          focus:outline-none
        `}
        aria-label="Main navigation"
        aria-expanded={isOpen}
        aria-hidden={!isOpen}
        tabIndex={-1}
      >
        <div className="flex flex-col h-full">
          {/* Header with close button */}
          <div className="flex items-center justify-between p-4 border-b border-gray-800 lg:hidden">
            <span className="text-lg font-semibold text-white">Menu</span>
            <button
              onClick={onClose}
              tabIndex={isOpen ? 0 : -1}
              className="p-2 rounded-md text-gray-400 hover:text-white hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-[var(--accent)] focus:ring-offset-2 focus:ring-offset-[var(--color-bg2)]"
              aria-label="Close navigation menu"
              data-testid="sidebar-close-btn"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Nav items */}
          <ul className="flex-1 overflow-y-auto py-4 space-y-1" role="menu" aria-label="Navigation menu">
            {NAV_ITEMS.map((item, index) => {
              const isActive = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <li key={item.href} role="none">
                  <Link
                    href={item.href}
                    ref={index === 0 ? firstFocusableRef : undefined}
                    role="menuitem"
                    onClick={handleItemClick}
                    className={`
                      flex items-center px-4 py-3 mx-2 rounded-lg text-sm font-medium transition-colors
                      ${isActive
                        ? "bg-[var(--accent)]/10 text-[var(--accent)] border-l-2 border-[var(--accent)]"
                        : "text-gray-300 hover:bg-gray-800 hover:text-white"
                      }
                      focus:outline-none focus:ring-2 focus:ring-[var(--accent)] focus:ring-offset-2 focus:ring-offset-[var(--color-bg2)]
                    `}
                    aria-current={isActive ? "page" : undefined}
                    tabIndex={isOpen ? 0 : -1}
                  >
                    <span className="mr-3">{item.icon}</span>
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>

          {/* Footer */}
          <div className="p-4 border-t border-gray-800">
            <p className="text-xs text-gray-500">
              Press <kbd className="px-1 py-0.5 bg-gray-800 rounded text-gray-300">Esc</kbd> to close
            </p>
          </div>
        </div>
      </nav>
    </>
  );
}