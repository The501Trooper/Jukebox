import enum
from datetime import datetime
from typing import Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class MediaType(str, enum.Enum):
    AUDIO = "AUDIO"
    VIDEO = "VIDEO"


class QueueStatus(str, enum.Enum):
    PENDING = "pending"
    PLAYING = "playing"
    PLAYED = "played"


class UserRole(str, enum.Enum):
    admin = "admin"
    advanced = "advanced"
    basic = "basic"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    first_name: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    pin_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    role: Mapped[UserRole] = mapped_column(Enum(UserRole), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class Artist(Base):
    __tablename__ = "artists"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    image_path: Mapped[str | None] = mapped_column(String(512))

    albums: Mapped[list["Album"]] = relationship(back_populates="artist", cascade="all, delete-orphan")
    media: Mapped[list["Media"]] = relationship(back_populates="artist")


class Album(Base):
    __tablename__ = "albums"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    artist_id: Mapped[int] = mapped_column(ForeignKey("artists.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    release_year: Mapped[int | None] = mapped_column(Integer)
    cover_art_path: Mapped[str | None] = mapped_column(String(512))

    artist: Mapped["Artist"] = relationship(back_populates="albums")
    media: Mapped[list["Media"]] = relationship(back_populates="album", cascade="all, delete-orphan")


class MediaRoot(Base):
    __tablename__ = "media_roots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    path: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_scanned_at: Mapped[datetime | None] = mapped_column(DateTime)

    media: Mapped[list["Media"]] = relationship(back_populates="media_root")


class Media(Base):
    __tablename__ = "media"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    album_id: Mapped[int | None] = mapped_column(ForeignKey("albums.id", ondelete="SET NULL"), index=True)
    artist_id: Mapped[int | None] = mapped_column(ForeignKey("artists.id", ondelete="SET NULL"), index=True)
    media_root_id: Mapped[int] = mapped_column(ForeignKey("media_roots.id", ondelete="CASCADE"), nullable=False, index=True)

    title: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    file_path: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True, index=True)
    type: Mapped[MediaType] = mapped_column(Enum(MediaType), nullable=False)

    duration_seconds: Mapped[float | None] = mapped_column(Float)
    track_number: Mapped[int | None] = mapped_column(Integer)
    release_year: Mapped[int | None] = mapped_column(Integer)
    genre: Mapped[str | None] = mapped_column(String(128))
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    cover_art_path: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)

    last_scanned_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    is_missing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    album: Mapped["Album | None"] = relationship(back_populates="media")
    artist: Mapped["Artist | None"] = relationship(back_populates="media")
    media_root: Mapped["MediaRoot"] = relationship(back_populates="media")
    queue_items: Mapped[list["QueueItem"]] = relationship(back_populates="media")
    media_files: Mapped[list["MediaFile"]] = relationship(back_populates="media", cascade="all, delete-orphan")


class MediaFile(Base):
    """One row per physical file path that represents a Media item.

    A single Media row can have multiple MediaFile rows when the same
    track exists under different library roots or directory structures.
    The playback loop picks the first non-missing path.
    """
    __tablename__ = "media_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    media_id: Mapped[int] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), nullable=False, index=True)
    media_root_id: Mapped[int] = mapped_column(ForeignKey("media_roots.id", ondelete="CASCADE"), nullable=False, index=True)
    file_path: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True, index=True)
    is_missing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    last_scanned_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())

    media: Mapped["Media"] = relationship(back_populates="media_files")
    media_root: Mapped["MediaRoot"] = relationship()


class QueueItem(Base):
    __tablename__ = "queue"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    media_id: Mapped[int] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), nullable=False, index=True)
    sort_order: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[QueueStatus] = mapped_column(
        Enum(QueueStatus), nullable=False, default=QueueStatus.PENDING, index=True
    )
    enqueued_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    enqueued_by_user_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    enqueue_source: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)

    media: Mapped["Media"] = relationship(back_populates="queue_items")


class PlayHistory(Base):
    __tablename__ = "play_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    media_id: Mapped[int] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    played_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now(), index=True)
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    play_duration_seconds: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    media: Mapped["Media"] = relationship()
    user: Mapped[Optional["User"]] = relationship()


class AppConfig(Base):
    __tablename__ = "app_config"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    key: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    value: Mapped[str] = mapped_column(Text, nullable=False)
