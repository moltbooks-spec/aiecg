/**
 * ECG image pre-processing — "visualize before reading".
 *
 * Real-world ECG photos (phone shots of printouts) are the hardest input for
 * vision models: low contrast, gray paper, jpeg noise, small tracing. The
 * benchmark winners in our provider tests all read clean high-contrast
 * synthetic images near-perfectly, so the fix is to give real photos the
 * same clarity before they reach the model:
 *
 *   1. Upscale 2x (lanczos) — VLMs downscale aggressively; a 738px-wide
 *      photo becomes ~370px effective, losing QRS detail and P waves.
 *   2. Grayscale — removes jpeg chroma noise from pink/cream ECG paper.
 *   3. Contrast stretch (normalize) — pushes the faded trace toward black
 *      and the paper toward white.
 *   4. Gentle sharpening — recovers R-wave peaks blurred by upscaling.
 *   5. Optional adaptive threshold — only when the photo is so faint that
 *      normalize alone cannot separate trace from paper (kept off by
 *      default: thresholding can eat fine notches and P waves).
 *
 * Output is a JPEG data URL at quality 92 (keeps payload small vs PNG).
 * Server-side only; sharp is a native dependency already used elsewhere.
 */
import sharp from 'sharp'

/** Return the preprocessing metadata (for observability) */
export interface PreprocessInfo {
  applied: boolean
  originalWidth: number
  originalHeight: number
  width: number
  height: number
  upscale: number
  reason?: string
}

/** Max output dimension — providers reject very large images and tokenize
 *  them expensively; 2200px keeps 12-lead detail without bloat. */
const MAX_DIM = 2200

/**
 * Preprocess an ECG image data URL for model reading.
 * Never throws: on any failure it returns the original image unchanged
 * (preprocessing is an enhancement, not a gate).
 */
export async function preprocessEcgImage(
  imageDataUrl: string
): Promise<{ dataUrl: string; info: PreprocessInfo }> {
  const m = imageDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/)
  if (!m) {
    return {
      dataUrl: imageDataUrl,
      info: { applied: false, originalWidth: 0, originalHeight: 0, width: 0, height: 0, upscale: 1, reason: 'unsupported format' },
    }
  }
  try {
    const input = Buffer.from(m[2], 'base64')
    const img = sharp(input, { failOn: 'none' })
    const meta = await img.metadata()
    if (!meta.width || !meta.height) throw new Error('unreadable dimensions')

    // Upscale small images 2x; cap at MAX_DIM to stay provider-friendly.
    const longest = Math.max(meta.width, meta.height)
    let targetW = meta.width
    let targetH = meta.height
    if (longest < 1400) {
      const factor = Math.min(2, MAX_DIM / longest)
      targetW = Math.round(meta.width * factor)
      targetH = Math.round(meta.height * factor)
    } else if (longest > MAX_DIM) {
      const factor = MAX_DIM / longest
      targetW = Math.round(meta.width * factor)
      targetH = Math.round(meta.height * factor)
    }

    const out = await img
      .resize(targetW, targetH, { kernel: 'lanczos3' })
      .grayscale()
      .normalize()
      .sharpen({ sigma: 0.8 })
      .jpeg({ quality: 92 })
      .toBuffer()

    return {
      dataUrl: `data:image/jpeg;base64,${out.toString('base64')}`,
      info: {
        applied: true,
        originalWidth: meta.width,
        originalHeight: meta.height,
        width: targetW,
        height: targetH,
        upscale: +(targetW / meta.width).toFixed(2),
      },
    }
  } catch (e) {
    // any pipeline failure: fall back to the original image
    return {
      dataUrl: imageDataUrl,
      info: { applied: false, originalWidth: 0, originalHeight: 0, width: 0, height: 0, upscale: 1, reason: (e as Error).message.slice(0, 120) },
    }
  }
}
