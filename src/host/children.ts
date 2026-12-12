import type * as ReactTypes from "react";

/** Transform host element outputs without invoking child components. */
export function createChildMapper(React: typeof ReactTypes) {
  function map(
    node: ReactTypes.ReactNode,
    transform: (
      element: ReactTypes.ReactElement<Record<string, unknown>>,
    ) => ReactTypes.ReactNode,
  ): ReactTypes.ReactNode {
    return React.Children.map(node, (child) => {
      if (!React.isValidElement<Record<string, unknown>>(child)) return child;
      const element =
        child.props.children === undefined
          ? child
          : React.cloneElement(child, {
              children: map(
                child.props.children as ReactTypes.ReactNode,
                transform,
              ),
            });
      return transform(element);
    });
  }
  return map;
}
