import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        startEditor()
        window?.makeKeyAndVisible()
    }

    private func startEditor() {
        do {
            try WarshaServer.shared.start()
            window?.rootViewController = WarshaViewController()
        } catch {
            let view = UIViewController()
            view.view.backgroundColor = .systemBackground
            window?.rootViewController = view
            window?.makeKeyAndVisible()
            let arabic = Locale.preferredLanguages.first?.hasPrefix("ar") == true
            let alert = UIAlertController(title: arabic ? "تعذّر فتح ورشة" : "Warsha could not start",
                                          message: arabic ? "تعذّر فتح مساحة العمل المحلية." : "The local workspace could not open.",
                                          preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: arabic ? "إعادة المحاولة" : "Try again", style: .default) { [weak self] _ in self?.startEditor() })
            view.present(alert, animated: true)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
