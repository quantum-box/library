import ImageIO
import UIKit

enum Photo {
    /// A photo as the server takes it: upright, at most 2048 points on its
    /// longer side, on white where it was transparent.
    static func jpeg(_ data: Data) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2048,
            ]
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            return UIGraphicsImageRenderer(bounds: bounds, format: format).jpegData(withCompressionQuality: 0.85) { context in
                UIColor.white.setFill()
                context.fill(bounds)
                UIImage(cgImage: image).draw(in: bounds)
            }
        }.value
    }
}
