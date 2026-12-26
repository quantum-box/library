import Foundation

enum HTTP {
    static func getJSON<T: Decodable>(_ url: URL) async throws -> T {
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return try await decode(url, try await perform(request))
    }

    static func send<T: Decodable>(_ url: URL, json: [String: Any], headers: [String: String] = [:]) async throws -> T {
        try await decode(url, try await post(url, json: json, headers: headers))
    }

    static func post(_ url: URL, json: [String: Any], headers: [String: String] = [:]) async throws -> (Data, Int) {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.httpBody = try JSONSerialization.data(withJSONObject: json)
        return try await perform(request)
    }

    static func post(_ url: URL, form: [String: String]) async throws -> (Data, Int) {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(formEncode(form).utf8)
        return try await perform(request)
    }

    static func formEncode(_ form: [String: String]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return form.sorted { $0.key < $1.key }
            .map { key, value in
                let k = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
                let v = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
                return "\(k)=\(v)"
            }
            .joined(separator: "&")
    }

    static func perform(_ request: URLRequest) async throws -> (Data, Int) {
        let answer = try await answer(request)
        return (answer.data, answer.status)
    }

    static func answer(_ request: URLRequest) async throws -> RESTAnswer {
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let http = response as? HTTPURLResponse
            return RESTAnswer(status: http?.statusCode ?? 0, data: data, etag: http?.value(forHTTPHeaderField: "ETag"))
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch let error as URLError {
            throw LibraryError("通信できませんでした: \(error.localizedDescription)", kind: .offline)
        } catch {
            throw LibraryError("通信できませんでした: \(error.localizedDescription)")
        }
    }

    static func decode<T: Decodable>(_ url: URL, _ result: (Data, Int)) throws -> T {
        let (data, status) = result
        guard (200..<300).contains(status) else {
            throw LibraryError(describe(status: status, body: data))
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw LibraryError("\(url.path()) の応答を読めませんでした: \(error.localizedDescription)")
        }
    }

    static func describe(status: Int, body: Data) -> String {
        switch status {
        case 401: return "ログインの有効期限が切れました。もう一度ログインしてください。"
        case 403: return "この操作をする権限がありません。"
        case 404: return "見つかりませんでした。"
        default:
            let text = String(decoding: body.prefix(200), as: UTF8.self)
            return "サーバーエラー (HTTP \(status)) \(text)"
        }
    }
}
