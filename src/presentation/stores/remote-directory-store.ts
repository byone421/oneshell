import { create } from 'zustand';
import type { DirectoryListing } from '@/domain/entities/sftp';
import { directoryState } from './directory-store';

export const useRemoteDirectoryStore = create(directoryState<DirectoryListing>());
