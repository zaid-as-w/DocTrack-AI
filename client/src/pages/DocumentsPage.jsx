import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search,
  Filter,
  Plus,
  FileText,
  Calendar,
  Eye,
  Trash2,
  RefreshCw,
  AlertCircle,
  Camera,
  Download,
  Lock
} from 'lucide-react';
import StatusPill from '../components/common/StatusPill';
import EmptyState from '../components/common/EmptyState';
import UploadModal from '../components/document/UploadModal';
import PasswordPromptModal from '../components/document/PasswordPromptModal';
import DecryptedPreviewModal from '../components/document/DecryptedPreviewModal';
import { DEMO_CATEGORIES } from '../data/demoData';
import Toast from '../components/common/Toast';
import {
  getDocuments,
  deleteDocument,
  previewEncryptedDocument,
  downloadEncryptedDocument,
  triggerBlobDownload
} from '../services/api';

export default function DocumentsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const initialSearch = searchParams.get('q') || '';
  const initialCategory = searchParams.get('category') || 'all';

  const [documents, setDocuments] = useState([]);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [selectedCategory, setSelectedCategory] = useState(initialCategory);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sensitivityFilter, setSensitivityFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [openWithCamera, setOpenWithCamera] = useState(false);

  // Vault Password Prompt & Decrypted Preview Modal State
  const [promptState, setPromptState] = useState({ isOpen: false, mode: 'preview', doc: null, loading: false, error: null });
  const [previewState, setPreviewState] = useState({ isOpen: false, data: null });

  const fetchDocs = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getDocuments();
      if (res.success && Array.isArray(res.data)) {
        setDocuments(res.data);
      } else {
        setDocuments([]);
        setError(res.message || 'Failed to retrieve documents.');
      }
    } catch (err) {
      setDocuments([]);
      setError(err.message || 'Failed to retrieve documents.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDocs();
  }, []);

  useEffect(() => {
    if (searchParams.get('camera') === 'true') {
      setOpenWithCamera(true);
      setIsUploadOpen(true);
    } else if (searchParams.get('upload') === 'true') {
      setIsUploadOpen(true);
    }
    const qParam = searchParams.get('q');
    if (qParam !== null) {
      setSearchQuery(qParam);
    }
    const catParam = searchParams.get('category');
    if (catParam !== null) {
      setSelectedCategory(catParam);
    }
  }, [searchParams]);

  const openPasswordPrompt = (mode, doc, e) => {
    if (e) e.stopPropagation();
    setPromptState({ isOpen: true, mode, doc, loading: false, error: null });
  };

  const closePasswordPrompt = () => {
    setPromptState({ isOpen: false, mode: 'preview', doc: null, loading: false, error: null });
  };

  const handlePasswordPromptSubmit = async (password) => {
    const { mode, doc } = promptState;
    if (!doc) return;
    const docId = doc.id || doc._id;

    setPromptState(prev => ({ ...prev, loading: true, error: null }));
    try {
      if (mode === 'preview') {
        const decrypted = await previewEncryptedDocument(docId, password);
        closePasswordPrompt();
        setPreviewState({ isOpen: true, data: decrypted });
      } else if (mode === 'download') {
        const decrypted = await downloadEncryptedDocument(docId, password);
        triggerBlobDownload(decrypted.blob, decrypted.fileName || doc.fileName || doc.title);
        closePasswordPrompt();
        setToast({ message: `Decrypted & downloaded "${decrypted.fileName || doc.fileName}".`, type: 'success' });
      } else if (mode === 'delete') {
        await deleteDocument(docId, password);
        setDocuments(prev => prev.filter(d => (d.id || d._id) !== docId));
        closePasswordPrompt();
        setToast({ message: 'Document deleted permanently.', type: 'success' });
      }
    } catch (err) {
      setPromptState(prev => ({
        ...prev,
        loading: false,
        error: err.message || 'Operation failed. Please check the password and try again.'
      }));
    }
  };

  const handleUploadSuccess = (newDoc) => {
    setDocuments(prev => {
      const targetId = newDoc.id || newDoc._id;
      const exists = prev.some(d => (d.id || d._id) === targetId);
      if (exists) {
        return prev.map(d => ((d.id || d._id) === targetId ? newDoc : d));
      }
      return [newDoc, ...prev];
    });
  };

  const filteredDocuments = useMemo(() => {
    return documents.filter(doc => {
      // Category filter
      if (selectedCategory !== 'all' && doc.categoryId !== selectedCategory) {
        return false;
      }
      // Status filter
      if (statusFilter !== 'ALL' && doc.status !== statusFilter) {
        return false;
      }
      // Sensitivity filter
      if (sensitivityFilter !== 'ALL') {
        const docSens = doc.sensitivity || doc.classification?.sensitivity || 'STANDARD';
        if (docSens !== sensitivityFilter) return false;
      }
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesTitle = doc.title?.toLowerCase().includes(q);
        const matchesNumber = (doc.docNumber || '').toLowerCase().includes(q);
        const matchesOwner = (doc.profileName || '').toLowerCase().includes(q);
        const matchesTags = (doc.tags || []).some(t => t.toLowerCase().includes(q));
        if (!matchesTitle && !matchesNumber && !matchesOwner && !matchesTags) return false;
      }
      return true;
    });
  }, [documents, searchQuery, selectedCategory, statusFilter, sensitivityFilter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
      {/* Page Title & Action Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>
            Document Repository
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.92rem', marginTop: '3px' }}>
            Inspect, upload, manage, and delete indexed personal and asset records.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={fetchDocs}
            disabled={loading}
            title="Refresh documents list"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setOpenWithCamera(true);
              setIsUploadOpen(true);
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600 }}
          >
            <Camera size={16} color="#10B981" />
            <span>Scan with Camera</span>
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setOpenWithCamera(false);
              setIsUploadOpen(true);
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <Plus size={18} strokeWidth={2.5} />
            <span>Upload New File</span>
          </button>
        </div>
      </div>

      {/* Filter and Search Toolbar */}
      <div className="card" style={{ padding: '1.25rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'center', justifyContent: 'space-between' }}>
          {/* Search box */}
          <div className="search-container" style={{ width: '300px' }}>
            <Search size={16} color="var(--text-muted)" />
            <input
              type="text"
              placeholder="Search by title, number, owner..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="search-input"
            />
          </div>

          {/* Status Tabs */}
          <div style={{ display: 'flex', gap: '0.35rem', backgroundColor: 'var(--bg-subtle)', padding: '4px', borderRadius: 'var(--radius-md)' }}>
            {[
              { key: 'ALL', label: 'All' },
              { key: 'ACTIVE', label: 'Active' },
              { key: 'EXPIRING_SOON', label: 'Expiring Soon' },
              { key: 'EXPIRED', label: 'Expired' }
            ].map(({ key, label }) => (
              <button
                key={key}
                type="button"
                className={`btn btn-sm ${statusFilter === key ? 'btn-secondary' : 'btn-ghost'}`}
                style={{
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: statusFilter === key ? '#FFFFFF' : 'transparent',
                  boxShadow: statusFilter === key ? 'var(--shadow-sm)' : 'none'
                }}
                onClick={() => setStatusFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Category Dropdown */}
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            style={{
              padding: '0.5rem 0.85rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-light)',
              backgroundColor: '#FFFFFF',
              color: 'var(--text-primary)',
              fontWeight: 500
            }}
          >
            <option value="all">All Categories ({documents.length})</option>
            {DEMO_CATEGORIES.map(cat => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          {/* Sensitivity Filter Dropdown */}
          <select
            value={sensitivityFilter}
            onChange={(e) => setSensitivityFilter(e.target.value)}
            style={{
              padding: '0.5rem 0.85rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-light)',
              backgroundColor: '#FFFFFF',
              color: 'var(--text-primary)',
              fontWeight: 500
            }}
          >
            <option value="ALL">All Sensitivities</option>
            <option value="HIGH">High (Restricted PII)</option>
            <option value="MEDIUM">Medium Sensitivity</option>
            <option value="LOW">Low (Standard)</option>
          </select>
        </div>
      </div>

      {/* Error state banner */}
      {error && (
        <div style={{ padding: '1rem 1.25rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 'var(--radius-md)', color: '#991B1B', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <AlertCircle size={18} color="#DC2626" />
            <span style={{ fontSize: '0.9rem', fontWeight: 500 }}>{error}</span>
          </div>
          <button type="button" onClick={fetchDocs} className="btn btn-secondary btn-sm" style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem' }}>
            Retry
          </button>
        </div>
      )}

      {/* Document Records List */}
      {filteredDocuments.length === 0 ? (
        <EmptyState
          title="No documents found"
          description="There are currently no records matching your active search, category, or sensitivity filters."
          actionLabel="Clear Filters"
          onAction={() => {
            setSearchQuery('');
            setSelectedCategory('all');
            setStatusFilter('ALL');
            setSensitivityFilter('ALL');
          }}
        />
      ) : (
        <div className="doc-table-wrapper">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Document Details</th>
                <th>Category</th>
                <th>Sensitivity</th>
                <th>Profile Owner</th>
                <th>Issue Date</th>
                <th>Expiry Date</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocuments.map(doc => (
                <tr key={doc.id || doc._id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: 'var(--brand-light)',
                          color: 'var(--brand-dark)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}
                      >
                        <FileText size={20} />
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={() => navigate(`/documents/${doc.id || doc._id}`)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            textAlign: 'left',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.4rem'
                          }}
                          title="Open document details & metadata"
                        >
                          <span>{doc.title}</span>
                          {doc.isEncrypted && (
                            <span
                              title="AES-256-GCM Encrypted"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.2rem',
                                fontSize: '0.64rem',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 'var(--radius-pill)',
                                backgroundColor: '#ECFDF5',
                                color: '#047857',
                                border: '1px solid #A7F3D0'
                              }}
                            >
                              <Lock size={10} />
                              <span>Locked</span>
                            </span>
                          )}
                        </button>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {doc.docNumber || 'No official #'} • {doc.fileSize || 'Stored'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span
                      style={{
                        fontSize: '0.8rem',
                        color: 'var(--text-secondary)',
                        backgroundColor: 'var(--bg-subtle)',
                        padding: '3px 8px',
                        borderRadius: 'var(--radius-xs)'
                      }}
                    >
                      {doc.category}
                    </span>
                  </td>
                  <td>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-pill)',
                        backgroundColor:
                          (doc.sensitivity || doc.classification?.sensitivity) === 'HIGH'
                            ? '#FEE2E2'
                            : (doc.sensitivity || doc.classification?.sensitivity) === 'MEDIUM'
                            ? '#FFFBEB'
                            : '#ECFDF5',
                        color:
                          (doc.sensitivity || doc.classification?.sensitivity) === 'HIGH'
                            ? '#DC2626'
                            : (doc.sensitivity || doc.classification?.sensitivity) === 'MEDIUM'
                            ? '#D97706'
                            : '#059669',
                        border: `1px solid ${
                          (doc.sensitivity || doc.classification?.sensitivity) === 'HIGH'
                            ? '#FECACA'
                            : (doc.sensitivity || doc.classification?.sensitivity) === 'MEDIUM'
                            ? '#FDE68A'
                            : '#A7F3D0'
                        }`
                      }}
                    >
                      {doc.sensitivity || doc.classification?.sensitivity || 'STANDARD'}
                    </span>
                  </td>
                  <td>
                    <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                      {doc.profileName}
                    </span>
                  </td>
                  <td>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      {doc.issueDate}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                      <Calendar size={14} color="var(--text-muted)" />
                      <span style={{ fontWeight: 600, color: doc.status === 'EXPIRED' ? 'var(--status-expired-text)' : 'var(--text-primary)' }}>
                        {doc.expiryDate}
                      </span>
                    </div>
                  </td>
                  <td>
                    <StatusPill status={doc.processingStatus === 'processing' ? 'PROCESSING' : doc.status} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.35rem' }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title={doc.isEncrypted ? 'Unlock & Preview Secure File' : 'Preview Document'}
                        aria-label={`Preview ${doc.title}`}
                        onClick={(e) => {
                          if (doc.hasFile !== false) {
                            openPasswordPrompt('preview', doc, e);
                          } else {
                            navigate(`/documents/${doc.id || doc._id}`);
                          }
                        }}
                        style={{ color: 'var(--text-secondary)', padding: '0.45rem' }}
                      >
                        <Eye size={16} />
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title={doc.isEncrypted ? 'Unlock & Download Original File' : 'Download Document'}
                        aria-label={`Download ${doc.title}`}
                        disabled={doc.hasFile === false}
                        onClick={(e) => openPasswordPrompt('download', doc, e)}
                        style={{ color: doc.hasFile === false ? 'var(--text-muted)' : '#2563EB', padding: '0.45rem' }}
                      >
                        <Download size={16} />
                      </button>

                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title={doc.isEncrypted ? 'Delete Protected Document (Password Required)' : 'Delete Document'}
                        aria-label={`Delete ${doc.title}`}
                        onClick={(e) => openPasswordPrompt('delete', doc, e)}
                        style={{ color: '#DC2626', padding: '0.45rem' }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Upload Document Modal */}
      <UploadModal
        isOpen={isUploadOpen}
        onClose={() => {
          setIsUploadOpen(false);
          setOpenWithCamera(false);
        }}
        onSuccess={handleUploadSuccess}
        initialCameraOpen={openWithCamera}
      />

      {/* Unlock / Download / Delete Password Dialog */}
      <PasswordPromptModal
        isOpen={promptState.isOpen}
        mode={promptState.mode}
        document={promptState.doc}
        loading={promptState.loading}
        error={promptState.error}
        onClose={closePasswordPrompt}
        onSubmit={handlePasswordPromptSubmit}
      />

      {/* In-Memory Decrypted Preview Viewer */}
      <DecryptedPreviewModal
        isOpen={previewState.isOpen}
        previewData={previewState.data}
        onClose={() => setPreviewState({ isOpen: false, data: null })}
      />

      {toast && <Toast {...toast} onClose={() => setToast(null)} />}
    </div>
  );
}
