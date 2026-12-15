import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import layout from "@/components/landing/landing-frame.module.css";
import FAQ6 from "./faq-6";
import Footer5 from "./footer-5";

describe("landing page theme colors", () => {
  it("keeps FAQ prompts, numbers and revealed answers legible on the themed panel", () => {
    render(<FAQ6 />);

    const first = screen.getByRole("button", { name: /支持哪些文件/ });
    expect(screen.getByText("01")).toHaveClass("text-[var(--color-text-secondary)]");
    expect(screen.getByText("支持哪些文件？")).toHaveClass("text-[var(--color-text-primary)]");
    expect(screen.getByText(/PDF、Word/)).toHaveClass("text-[var(--color-text-primary)]");

    const second = screen.getByRole("button", { name: /我的项目和资料/ });
    fireEvent.click(second);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/看不到。项目/)).toHaveClass("text-[var(--color-text-primary)]");
  });

  it("uses a themed surface on both sections and readable text outside the footer panel", () => {
    render(<><FAQ6 /><Footer5 /></>);

    expect(screen.getByRole("heading", { name: /用之前/ }).closest("section")?.firstElementChild)
      .toHaveClass(layout.glassPanel);
    expect(screen.getByRole("contentinfo").firstElementChild).toHaveClass(layout.glassPanel);
    expect(screen.getByRole("link", { name: "技术架构" })).toHaveClass("text-[var(--color-text-secondary)]");
    expect(screen.getByRole("button", { name: "回到顶部" }).parentElement)
      .toHaveClass("text-[var(--color-text-primary)]");
  });
});
