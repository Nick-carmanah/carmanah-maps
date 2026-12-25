import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = CAPBridgeViewController()
        window?.makeKeyAndVisible()

        noteOpened(connectionOptions.urlContexts, when: "launch")
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        noteOpened(URLContexts, when: "running")
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    /// Harness only: note what iOS handed over when a file was opened in the
    /// app, where the Mac and inbox.html can read it (docs/crew-app-handoff.md §11).
    private func noteOpened(_ contexts: Set<UIOpenURLContext>, when: String) {
        guard !contexts.isEmpty,
              let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else { return }
        let folder = library.appendingPathComponent("NoCloud/maps/_harness", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("opened.log")
        var text = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        for context in contexts {
            text += "\(when)\t\(context.url.absoluteString)\topenInPlace=\(context.options.openInPlace)\n"
        }
        try? text.write(to: file, atomically: true, encoding: .utf8)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
