"use client";

import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  maxWidth?: "sm" | "md" | "lg";
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = "md",
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Progressive fallback for light-dismiss where HTMLDialogElement.closedBy is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, []);

  const maxWidthStyles = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-xl",
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-labelledby={title ? titleId : undefined}
      onClose={() => {
        if (isOpen) onClose();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${maxWidthStyles[maxWidth]} bg-white dark:bg-[#1d1f24] rounded-2xl border border-[#e0e3e7] dark:border-[#34373d] shadow-2xl p-6 text-[#1f1f1f] dark:text-[#e2e2e6] open:animate-in open:fade-in open:duration-150`}
    >
      <div className="flex items-center justify-between pb-3 border-b border-[#e0e3e7]/60 dark:border-[#34373d]">
        {title ? (
          <h1 id={titleId} className="text-base font-bold text-[#1f1f1f] dark:text-white">
            {title}
          </h1>
        ) : (
          <div />
        )}
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-full text-[#444746] dark:text-[#c4c6cf] hover:bg-[#f0f4f9] dark:hover:bg-[#282a2f] hover:text-[#1f1f1f] dark:hover:text-white transition-colors cursor-pointer"
          aria-label="Close dialog"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="pt-4 max-h-[75vh] overflow-y-auto">{children}</div>
    </dialog>
  );
};
