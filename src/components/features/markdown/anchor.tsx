import React from "react";
import { ExtraProps } from "react-markdown";
import { MarkdownAnchor } from "./markdown-renderer";

export function anchor({
  href,
  children,
  ...rest
}: React.ClassAttributes<HTMLAnchorElement> &
  React.AnchorHTMLAttributes<HTMLAnchorElement> &
  ExtraProps) {
  return (
    <MarkdownAnchor href={href} {...rest}>
      {children}
    </MarkdownAnchor>
  );
}
