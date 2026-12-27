import Testing
@testable import LibraryKit

struct ArtifactTests {
    @Test func whatIsMarkup() {
        #expect(Artifact.isMarkup(" \n<!doctype html>"))
        #expect(Artifact.isMarkup(""))
        #expect(!Artifact.isMarkup("# 見出し <b>"))
    }

    @Test func rulesGoBeforeTheAuthors() throws {
        let page = Artifact.fitted("<!DOCTYPE html><HTML><HEAD lang=ja><style>a{}</style></HEAD></HTML>")
        #expect(page.hasPrefix(#"<!DOCTYPE html><HTML><HEAD lang=ja><meta name="viewport""#))
        #expect(page.hasSuffix("</style><style>a{}</style></HEAD></HTML>"))
        // `<header>` is not a head.
        #expect(Artifact.fitted("<html><header>x</header></html>").hasPrefix("<html><head><meta"))
    }

    @Test func theAuthorsViewportStays() {
        let page = Artifact.fitted("<head><meta content='width=1200' name='viewport'></head>")
        #expect(!page.contains("device-width"))
        #expect(page.contains("max-width:100%"))
    }

    @Test func theDoctypeStaysFirst() {
        #expect(Artifact.fitted("\n<!doctype html>\n<p>x</p>").hasPrefix("\n<!doctype html><meta"))
        #expect(Artifact.fitted("<p>x</p>").hasSuffix("</style><p>x</p>"))
    }
}
