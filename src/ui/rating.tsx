import IconPencil from "@tabler/icons-react/dist/esm/icons/IconPencil.mjs";
import IconStar from "@tabler/icons-react/dist/esm/icons/IconStar.mjs";
import IconStarFilled from "@tabler/icons-react/dist/esm/icons/IconStarFilled.mjs";
import type { StashPluginApi } from "../host/stash/types";
import type { ViewerSession, ViewerSnapshot } from "../viewer/session";
import { messagesFor } from "./messages";

export function createRatingControl(api: StashPluginApi) {
  const React = api.React;
  return function RatingControl({
    session,
    snapshot,
    decimal,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly decimal: boolean;
    readonly locale: string;
  }) {
    const { common, viewer } = messagesFor(locale);
    const rating =
      snapshot.ratingWrite.targetRating100 !== undefined
        ? snapshot.ratingWrite.targetRating100
        : snapshot.image?.rating100;
    const value = rating ? String(rating / (decimal ? 10 : 20)) : "";
    const [draft, setDraft] = React.useState<string | null>(null);
    const [invalid, setInvalid] = React.useState(false);
    const [hover, setHover] = React.useState(0);
    const [feedback, setFeedback] = React.useState({ generation: 0, stars: 0 });
    const container = React.useRef<HTMLDivElement>(null);
    const input = React.useRef<HTMLInputElement>(null);
    const editable =
      snapshot.ratingEditable &&
      snapshot.status === "open" &&
      !snapshot.refreshing;
    const cancel = () => {
      setDraft(null);
      setInvalid(false);
    };
    React.useEffect(() => {
      setDraft(null);
      setInvalid(false);
    }, [decimal]);
    React.useEffect(() => {
      if (!feedback.stars) return;
      const timer = window.setTimeout(() => {
        setFeedback((previous) => ({ ...previous, stars: 0 }));
      }, 450);
      return () => window.clearTimeout(timer);
    }, [feedback]);
    React.useEffect(() => {
      if (draft === null) return;
      input.current?.focus();
      input.current?.select();
      const dismiss = (event: PointerEvent) => {
        if (
          event.target instanceof Node &&
          !container.current?.contains(event.target)
        ) {
          setDraft(null);
          setInvalid(false);
        }
      };
      document.addEventListener("pointerdown", dismiss);
      return () => document.removeEventListener("pointerdown", dismiss);
    }, [draft === null]);
    if (rating === undefined) return null;
    const submit = (text: string, system: "stars" | "decimal") =>
      session.dispatch({
        type: "set-rating",
        value: text,
        system,
        source: "rating",
      });
    const ratedStars = Math.round((rating ?? 0) / 20);
    const displayedValue = !decimal && hover > 0 ? hover : value;
    const numberClass = `glide-rating-number${displayedValue ? "" : " unrated"}`;
    const preview = hover > 0 && hover !== ratedStars;
    const stars = preview ? hover : ratedStars;
    const starIcon = (star: number) =>
      !preview && star <= ratedStars ? (
        <IconStarFilled size={17} />
      ) : (
        <IconStar size={17} />
      );
    return (
      <div className="glide-rating-block" ref={container}>
        <fieldset
          className="glide-rating"
          aria-label={`${viewer.rating.title}: ${value || viewer.rating.unrated}`}
          onMouseLeave={() => setHover(0)}
        >
          {decimal ? (
            <span className="glide-rating-stars" aria-hidden="true">
              <span className={value ? "rated" : undefined}>
                {value ? <IconStarFilled size={17} /> : <IconStar size={17} />}
              </span>
            </span>
          ) : (
            <span className="glide-rating-stars">
              {[1, 2, 3, 4, 5].map((star) =>
                snapshot.ratingEditable ? (
                  <button
                    key={star}
                    type="button"
                    disabled={!editable}
                    className={`glide-rating-star${!preview && star <= stars ? " rated" : ""}${preview && star <= hover ? " preview-active" : ""}`}
                    aria-label={viewer.rating.rateStars.replace(
                      "{stars}",
                      String(star),
                    )}
                    aria-pressed={star <= ratedStars}
                    onMouseEnter={() => {
                      if (
                        window.matchMedia?.(
                          "(min-width: 1024px) and (hover: hover)",
                        ).matches
                      )
                        setHover(star);
                    }}
                    onClick={() => {
                      cancel();
                      setHover(0);
                      const clear = rating === star * 20;
                      if (
                        submit(clear ? "" : String(star), "stars") ===
                        "accepted"
                      )
                        setFeedback((previous) => ({
                          generation: previous.generation + 1,
                          stars: clear ? 0 : star,
                        }));
                    }}
                  >
                    <span
                      key={star <= feedback.stars ? feedback.generation : star}
                      className={
                        star <= feedback.stars
                          ? "glide-star-feedback"
                          : undefined
                      }
                      style={{ animationDelay: `${(star - 1) * 0.05}s` }}
                      onAnimationEnd={() => {
                        if (star === feedback.stars)
                          setFeedback((previous) => ({
                            ...previous,
                            stars: 0,
                          }));
                      }}
                    >
                      {starIcon(star)}
                    </span>
                  </button>
                ) : (
                  <span
                    key={star}
                    className={star <= stars ? "rated" : undefined}
                    aria-hidden="true"
                  >
                    {starIcon(star)}
                  </span>
                ),
              )}
            </span>
          )}
          {draft !== null && snapshot.ratingEditable ? (
            <form
              className={`glide-rating-edit${invalid ? " invalid" : ""}`}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const result = submit(draft, decimal ? "decimal" : "stars");
                if (result === "accepted") cancel();
                else if (result === "invalid") setInvalid(true);
              }}
            >
              <input
                ref={input}
                type="text"
                disabled={!editable}
                inputMode="decimal"
                className="glide-rating-input"
                aria-label={viewer.rating.edit}
                aria-invalid={invalid}
                aria-describedby={
                  invalid
                    ? `glide-rating-error-${snapshot.image?.id}`
                    : undefined
                }
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setInvalid(false);
                }}
                onBlur={cancel}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancel();
                  }
                }}
              />
            </form>
          ) : snapshot.ratingEditable ? (
            <button
              type="button"
              disabled={!editable}
              className={numberClass}
              title={viewer.rating.edit}
              aria-label={viewer.rating.edit}
              onClick={() => {
                setDraft(value);
                setInvalid(false);
              }}
            >
              {displayedValue || viewer.rating.unrated}
              <IconPencil size={13} stroke={1.8} aria-hidden="true" />
            </button>
          ) : (
            <span className={numberClass}>
              {value || viewer.rating.unrated}
            </span>
          )}
        </fieldset>
        {invalid ? (
          <span
            id={`glide-rating-error-${snapshot.image?.id}`}
            className="glide-rating-error"
            role="alert"
          >
            {viewer.rating.invalid
              .replace("{min}", decimal ? "0.05" : "0.03")
              .replace("{max}", decimal ? "10" : "5")}
          </span>
        ) : null}
        {snapshot.ratingWrite.status === "saving" ||
        snapshot.ratingWrite.status === "recovering" ? (
          <output className="glide-rating-status">
            {snapshot.ratingWrite.status === "recovering"
              ? viewer.rating.recovering
              : common.saving}
          </output>
        ) : null}
      </div>
    );
  };
}
