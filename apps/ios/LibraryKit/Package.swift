// swift-tools-version: 6.0
// The parts of the app that do not touch UIKit: the markdown model the
// editor works on, OAuth sign-in, and the MCP calls. Kept apart so
// `swift test` checks them on the Mac without a simulator.
import PackageDescription

let package = Package(
    name: "LibraryKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [
        .library(name: "LibraryKit", targets: ["LibraryKit"]),
    ],
    targets: [
        .target(name: "LibraryKit"),
        .testTarget(name: "LibraryKitTests", dependencies: ["LibraryKit"]),
    ],
    swiftLanguageModes: [.v5]
)
