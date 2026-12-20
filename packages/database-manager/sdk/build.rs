fn main() {
    // SQLx includes existing files. Also rebuild when a migration is added.
    println!("cargo:rerun-if-changed=../migrations");
}
