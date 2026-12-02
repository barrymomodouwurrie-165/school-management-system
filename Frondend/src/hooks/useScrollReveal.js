import { useEffect, useRef } from "react";

const REVEAL_SELECTOR = "[data-scroll-reveal]";

const useScrollReveal = () => {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const prefersReducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (
      typeof IntersectionObserver === "undefined" ||
      prefersReducedMotion
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          entry.target.classList.toggle("is-visible", entry.isIntersecting);
        });
      },
      { threshold: 0, rootMargin: "0px 0px -48px 0px" },
    );

    const observeTargets = (element) => {
      if (element.matches(REVEAL_SELECTOR)) {
        observer.observe(element);
      }
      element.querySelectorAll(REVEAL_SELECTOR).forEach((target) => {
        observer.observe(target);
      });
    };

    root.classList.add("scroll-reveal-ready");
    observeTargets(root);

    const mutations = new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            observeTargets(node);
          }
        });
      });
    });
    mutations.observe(root, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, []);

  return rootRef;
};

export default useScrollReveal;
