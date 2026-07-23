/**
 * Pass-2 vision refine + verify for grounded point tags.
 * Keeps coordinate math and crop loops out of CompanionManager.
 */
import {
  ScreenshotResult,
  cropScreenshotRegion,
} from "./screenshot";
import {
  NvidiaNimService,
  GroundedTarget,
} from "../services/nvidia-nim";
import { neoConfig } from "../config/neo-config";
import { clamp } from "./window-helpers";

function cfg() {
  return neoConfig();
}

export type RefinedPoint = {
  x: number;
  y: number;
  label: string;
  screen: number;
};

/**
 * Refine up to 2 high-confidence targets; optional verify when refine fails.
 */
export async function refineAndVerifyTargets(
  ai: NvidiaNimService,
  targets: GroundedTarget[],
  screenshots: ScreenshotResult[],
  userQuery: string,
  opts: { verify: boolean }
): Promise<RefinedPoint[]> {
  const v = cfg().vision;
  const eligible = targets
    .filter((t) => t.confidence >= v.minPointConfidence)
    .slice(0, 2);

  const results = await Promise.all(
    eligible.map(async (tag) => {
      const shot = screenshots[tag.screen];
      if (!shot) return null;

      const imgW = shot.imageDimensions.width;
      const imgH = shot.imageDimensions.height;
      let x = clamp(Math.round(tag.x), 0, imgW - 1);
      let y = clamp(Math.round(tag.y), 0, imgH - 1);
      let refinedOk = false;

      for (const cropSize of v.refineCropSizes) {
        try {
          const crop = cropScreenshotRegion(shot, x, y, cropSize);
          const refined = await ai.refinePoint(
            crop.data,
            crop.claudeSize.w,
            crop.claudeSize.h,
            tag.label,
            userQuery
          );
          if (!refined) continue;
          const imgX = crop.origin.x + refined.x / crop.pxPerImageDim;
          const imgY = crop.origin.y + refined.y / crop.pxPerImageDim;
          x = clamp(Math.round(imgX), 0, imgW - 1);
          y = clamp(Math.round(imgY), 0, imgH - 1);
          refinedOk = true;
          break;
        } catch {
          /* try next crop size */
        }
      }

      if (!refinedOk && tag.confidence < v.minUnrefinedConfidence) {
        return null;
      }

      if (opts.verify && !refinedOk) {
        try {
          const verifyCrop = cropScreenshotRegion(shot, x, y, 220);
          const verdict = await ai.verifyTarget(
            verifyCrop.data,
            verifyCrop.claudeSize.w,
            verifyCrop.claudeSize.h,
            tag.label,
            userQuery
          );
          if (!verdict.match && tag.confidence < 0.7) {
            return null;
          }
        } catch {
          if (!refinedOk && tag.confidence < v.minUnrefinedConfidence) {
            return null;
          }
        }
      }

      return { x, y, label: tag.label, screen: tag.screen };
    })
  );

  return results.filter((r): r is RefinedPoint => r !== null);
}
