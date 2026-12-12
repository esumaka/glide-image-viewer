import { expect, it } from "vitest";
import { chooseSwipe, createSpring } from "../src/viewer/interaction/spring";

it("ends the extended critical spring at its first real endpoint intersection", () => {
  const spring = createSpring(0, 1, 0);
  expect(spring.duration).toBeCloseTo(357.883551, 5);
  expect(spring.sample(100).position).toBeCloseTo(0.54360907, 7);
  expect(spring.sample(100).velocity).toBeCloseTo(5.41995219, 7);
  expect(spring.sample(spring.duration)).toEqual({ position: 1, velocity: 0 });
  const returning = createSpring(0, 0, 2);
  expect(returning.sample(100).position).toBeCloseTo(0.0330597776, 9);
  expect(returning.sample(100).velocity).toBeCloseTo(-0.264478221, 8);
  expect(returning.sample(returning.duration).position).toBe(0);
});

it("judges reverse velocity before distance and uses normalized release thresholds", () => {
  expect(chooseSwipe(0.2199, 0.59)).toBe(0);
  expect(chooseSwipe(0.22, 0)).toBe(1);
  expect(chooseSwipe(0.1, 0.61)).toBe(1);
  expect(chooseSwipe(0.3, -0.21)).toBe(0);
  expect(chooseSwipe(-0.3, 0.21)).toBe(0);
  expect(chooseSwipe(0.1, 0.6)).toBe(1);
  expect(chooseSwipe(0.3, -0.2)).toBe(0);
  expect(chooseSwipe(0.015, -0.6)).toBe(-1);
  expect(chooseSwipe(0.015001, -0.6)).toBe(0);
});
