use std::{
    fs::{File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, Layer};

const MAX_BYTES: u64 = 2 * 1024 * 1024;

struct LogFile {
    path: PathBuf,
    file: Option<File>,
    size: u64,
}
impl LogFile {
    fn open(path: PathBuf) -> io::Result<Self> {
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let size = file.metadata()?.len();
        Ok(Self {
            path,
            file: Some(file),
            size,
        })
    }
    fn rotate(&mut self) -> io::Result<()> {
        self.file.take(); // Windows cannot rename an open file.
        let backup = self.path.with_extension("log.1");
        match std::fs::remove_file(&backup) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
        std::fs::rename(&self.path, backup)?;
        self.file = Some(
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)?,
        );
        self.size = 0;
        Ok(())
    }
}
impl Write for LogFile {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.size >= MAX_BYTES {
            self.rotate()?;
        }
        let count = bytes.len().min((MAX_BYTES - self.size) as usize);
        let written = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::other("Log unavailable"))?
            .write(&bytes[..count])?;
        self.size += written as u64;
        Ok(written)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file
            .as_mut()
            .ok_or_else(|| io::Error::other("Log unavailable"))?
            .flush()
    }
}

pub fn initialize(directory: &Path) -> io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let file = Arc::new(Mutex::new(LogFile::open(directory.join("oneshell.log"))?));
    // Only application events: SSH/dependency debug traces can contain authentication data.
    let layer = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(move || LogWriter(file.clone()))
        .with_filter(tracing_subscriber::filter::filter_fn(application_event));
    tracing_subscriber::registry()
        .with(layer)
        .try_init()
        .map_err(io::Error::other)
}

fn application_event(metadata: &tracing::Metadata<'_>) -> bool {
    metadata.target().starts_with("oneshell_lib") && *metadata.level() <= tracing::Level::INFO
}

pub fn initialize_stderr() {
    let layer = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(io::stderr)
        .with_filter(tracing_subscriber::filter::filter_fn(application_event));
    let _ = tracing_subscriber::registry().with(layer).try_init();
}

struct LogWriter(Arc<Mutex<LogFile>>);
impl Write for LogWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0
            .lock()
            .map_err(|_| io::Error::other("Log lock poisoned"))?
            .write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0
            .lock()
            .map_err(|_| io::Error::other("Log lock poisoned"))?
            .flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotation_bounds_both_files_and_keeps_recent_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("oneshell.log");
        let mut file = LogFile::open(path.clone()).unwrap();
        file.write_all(&vec![b'a'; MAX_BYTES as usize * 3 + 123])
            .unwrap();
        file.flush().unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 123);
        assert_eq!(
            std::fs::metadata(path.with_extension("log.1"))
                .unwrap()
                .len(),
            MAX_BYTES
        );
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 2);
    }
}
