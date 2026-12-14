// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ThemeToggle } from "./theme-toggle";

describe("ThemeToggle", () => {
  it("switches white to black and persists", () => {
    document.documentElement.dataset.theme = "light";
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to black mode" }));
    expect(document.documentElement.dataset.theme).toBe("black");
    expect(localStorage.getItem("pixel-studio-theme")).toBe("black");
    fireEvent.click(screen.getByRole("button", { name: "Switch to white mode" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});
