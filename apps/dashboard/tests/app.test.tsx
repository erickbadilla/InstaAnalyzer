import "./setup";
import { test, expect } from "bun:test";

import { render, screen } from "@testing-library/react";
import { SessionGate } from "../src/screens/SessionGate";
import { Link } from "../src/app/router";

test("SessionGate explains the bun-start flow and never asks for Instagram credentials", () => {
  render(<SessionGate />);
  expect(screen.getByText(/session required/i)).toBeTruthy();
  expect(screen.getByText("bun start")).toBeTruthy();
  // The point of the gate (spec §15): no credential prompts, ever.
  expect(screen.queryByText(/password/i)).toBeNull();
});

test("Link renders a hash href for the SPA fallback", () => {
  render(<Link to="/operations/01H9">ops</Link>);
  expect(screen.getByRole("link").getAttribute("href")).toBe("#/operations/01H9");
});
