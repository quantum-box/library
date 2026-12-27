fn main() {
    whisker_cng::run(|app| {
        app.name("Library")
            .bundle_id("com.quantumbox.library.native")
            .background("#F2F2F7")
            .url_scheme("com.quantumbox.library.native")
            .version("0.1.0")
            .build_number(1);

        app.android(|a| {
            a.package("com.quantumbox.library.native")
                .application_id("com.quantumbox.library.native")
                .launcher_activity(".MainActivity")
                .min_sdk(24)
                .target_sdk(34);
        });

        app.ios(|i| {
            i.bundle_id("com.quantumbox.library.native")
                .scheme("Library")
                .deployment_target("15.0");
        });
    });
}
