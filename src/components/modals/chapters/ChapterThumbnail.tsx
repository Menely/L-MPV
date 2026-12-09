import { memo, useEffect, useState } from "react";
import { Film } from "lucide-react";

export interface ChapterThumbnailProps {
  chapterIndex: number;
  src?: string | null;
  failed?: boolean;
  onFailed: (chapterIndex: number) => void;
}

/**
 * Chapter list thumbnail slot that keeps the shimmer placeholder active until
 * the decoded image paints, then reveals the frame with a blur-to-sharp transition.
 */
export const ChapterThumbnail = memo(function ChapterThumbnail({
  chapterIndex,
  src,
  failed = false,
  onFailed,
}: ChapterThumbnailProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const isLoaded = Boolean(src && loadedSrc === src && !failed);

  useEffect(() => {
    if (!src || failed) {
      setLoadedSrc(null);
    }
  }, [src, failed]);

  const stateClass = isLoaded
    ? "chapter-item__thumb--ready"
    : failed
      ? "chapter-item__thumb--failed"
      : "chapter-item__thumb--loading";

  return (
    <div className={`chapter-item__thumb ${stateClass}`} aria-hidden="true">
      <Film
        size={15}
        strokeWidth={1.75}
        className={`chapter-item__thumb-placeholder${
          isLoaded ? " chapter-item__thumb-placeholder--hidden" : ""
        }`}
      />
      {src && !failed && (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          className={`chapter-item__thumb-img${
            isLoaded ? " chapter-item__thumb-img--loaded" : ""
          }`}
          onLoad={() => setLoadedSrc(src)}
          onError={() => {
            setLoadedSrc(null);
            onFailed(chapterIndex);
          }}
        />
      )}
    </div>
  );
});
