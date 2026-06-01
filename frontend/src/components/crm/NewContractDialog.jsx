import React, { useMemo, useState } from 'react';
import { base44 } from '@/api/base44Client';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { FileText, Loader2, ArrowLeft, ArrowRight, UserPlus, Users, Target } from 'lucide-react';
import { toast } from 'sonner';

// Multi-step new-contract flow:
//   1. Pick one of the eight Enix contract templates
//   2. Pick a recipient: existing Customer, existing Lead, or "Add new" (manual)
//   3. Fields autofill from the chosen record (manual for Add new); user edits
//      any field; save creates the contract.

const CATEGORY_LABEL = {
  residential: 'Residential',
  commercial: 'Commercial',
  certificate: 'Certificate',
  change_order: 'Change Order',
};

const RECIPIENT_TABS = [
  { key: 'customer', label: 'Client', icon: Users },
  { key: 'lead', label: 'Lead', icon: Target },
  { key: 'manual', label: 'Add new', icon: UserPlus },
];

function FieldInput({ field, value, onChange }) {
  const common = {
    id: `f-${field.key}`,
    value: value ?? '',
    onChange: (e) => onChange(field.key, e.target.value),
  };
  if (field.type === 'textarea') {
    return <Textarea rows={3} {...common} placeholder={field.placeholder} />;
  }
  const inputType =
    field.type === 'currency' || field.type === 'number'
      ? 'number'
      : field.type === 'date'
        ? 'date'
        : field.type === 'email'
          ? 'email'
          : field.type === 'tel'
            ? 'tel'
            : 'text';
  return (
    <Input
      type={inputType}
      step={field.type === 'currency' ? '0.01' : undefined}
      placeholder={field.placeholder}
      {...common}
    />
  );
}

export default function NewContractDialog({ open, onOpenChange }) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState(1);
  const [templateKey, setTemplateKey] = useState('');
  const [recipientType, setRecipientType] = useState('customer');
  const [recipientId, setRecipientId] = useState('');
  const [fieldValues, setFieldValues] = useState({});
  const [autofilling, setAutofilling] = useState(false);

  const reset = () => {
    setStep(1);
    setTemplateKey('');
    setRecipientType('customer');
    setRecipientId('');
    setFieldValues({});
  };

  const close = () => {
    onOpenChange(false);
    setTimeout(reset, 200);
  };

  const { data: templatesResp } = useQuery({
    queryKey: ['contract-template-list'],
    queryFn: () => base44.functions.invoke('listContractTemplates'),
    enabled: open,
  });
  const templates = templatesResp?.data?.items ?? [];

  const { data: templateDetailResp } = useQuery({
    queryKey: ['contract-template', templateKey],
    queryFn: () => base44.functions.invoke('getContractTemplate', { key: templateKey }),
    enabled: open && !!templateKey,
  });
  const template = templateDetailResp?.data ?? null;

  const { data: customers = [] } = useQuery({
    queryKey: ['customers', 'for-contracts'],
    queryFn: () => base44.entities.Customer.list('-created_at', 200),
    enabled: open && recipientType === 'customer',
  });

  const { data: leads = [] } = useQuery({
    queryKey: ['leads', 'for-contracts'],
    queryFn: () => base44.entities.Lead.list('-created_at', 200),
    enabled: open && recipientType === 'lead',
  });

  const groupedFields = useMemo(() => {
    if (!template) return [];
    const groups = {};
    for (const f of template.fields) {
      (groups[f.group] ||= []).push(f);
    }
    return Object.entries(groups);
  }, [template]);

  const setField = (key, val) => setFieldValues((prev) => ({ ...prev, [key]: val }));

  // When a recipient is chosen, pull server-resolved autofill values.
  const applyAutofill = async (type, id) => {
    if (type === 'manual' || !id || !templateKey) return;
    setAutofilling(true);
    try {
      const resp = await base44.functions.invoke('getContractAutofill', {
        key: templateKey,
        recipientType: type,
        recipientId: id,
      });
      setFieldValues((prev) => ({ ...resp.data.field_values, ...prev }));
      toast.success('Autofilled from record');
    } catch (e) {
      toast.error(e?.message || 'Autofill failed');
    } finally {
      setAutofilling(false);
    }
  };

  const createMutation = useMutation({
    mutationFn: (payload) => base44.functions.invoke('createContractFromTemplate', payload),
    onSuccess: (resp) => {
      queryClient.invalidateQueries({ queryKey: ['contracts'] });
      toast.success(`Contract ${resp.data.contract_number} created`);
      close();
    },
    onError: (e) => toast.error(e?.message || 'Failed to create contract'),
  });

  const canProceedFromStep1 = !!templateKey;
  const canProceedFromStep2 =
    recipientType === 'manual' || (!!recipientId && !!template);

  const handleCreate = () => {
    if (!template) return;
    const missing = template.fields
      .filter((f) => f.required && !String(fieldValues[f.key] || '').trim())
      .map((f) => f.label);
    if (missing.length) {
      toast.error(`Required: ${missing.join(', ')}`);
      return;
    }
    const priceRaw =
      fieldValues.total_amount || fieldValues.total || fieldValues.revised_total;
    createMutation.mutate({
      template_key: templateKey,
      recipient_type: recipientType,
      recipient_id: recipientType === 'manual' ? null : recipientId || null,
      field_values: fieldValues,
      contract_price: priceRaw ? Number(priceRaw) : undefined,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? onOpenChange(true) : close())}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            New contract
            <span className="text-sm font-normal text-muted-foreground ml-2">
              Step {step} of 3
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* Step 1 — choose a contract template */}
        {step === 1 && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Select a contract to use.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {templates.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTemplateKey(t.key)}
                  className={`text-left rounded-lg border p-3 transition-colors ${
                    templateKey === t.key
                      ? 'border-primary ring-1 ring-primary bg-primary/5'
                      : 'hover:bg-muted/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <FileText className="w-4 h-4 mt-0.5 text-muted-foreground shrink-0" />
                    <Badge variant="outline" className="text-[10px]">
                      {CATEGORY_LABEL[t.category] || t.category}
                    </Badge>
                  </div>
                  <p className="font-semibold text-sm mt-1">{t.name}</p>
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                    {t.description}
                  </p>
                  {t.attachesPage2Terms && (
                    <p className="text-[10px] text-muted-foreground mt-1">
                      + Page 2 Terms &amp; Conditions
                    </p>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Step 2 — choose recipient */}
        {step === 2 && (
          <div className="space-y-3">
            <div className="flex gap-2">
              {RECIPIENT_TABS.map((tab) => {
                const Icon = tab.icon;
                return (
                  <Button
                    key={tab.key}
                    type="button"
                    variant={recipientType === tab.key ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => {
                      setRecipientType(tab.key);
                      setRecipientId('');
                    }}
                  >
                    <Icon className="w-4 h-4 mr-1" /> {tab.label}
                  </Button>
                );
              })}
            </div>

            {recipientType === 'customer' && (
              <div className="space-y-1">
                <Label>Client</Label>
                <Select
                  value={recipientId}
                  onValueChange={(v) => {
                    setRecipientId(v);
                    applyAutofill('customer', v);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select a client…" />
                  </SelectTrigger>
                  <SelectContent>
                    {customers.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} {c.email ? `· ${c.email}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {recipientType === 'lead' && (
              <div className="space-y-1">
                <Label>Lead</Label>
                <Select
                  value={recipientId}
                  onValueChange={(v) => {
                    setRecipientId(v);
                    applyAutofill('lead', v);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select a lead…" />
                  </SelectTrigger>
                  <SelectContent>
                    {leads.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {[l.first_name, l.last_name].filter(Boolean).join(' ')}
                        {l.email ? ` · ${l.email}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {recipientType === 'manual' && (
              <p className="text-sm text-muted-foreground">
                You'll enter all details manually on the next step (nothing is
                autofilled).
              </p>
            )}

            {autofilling && (
              <p className="text-xs text-muted-foreground flex items-center gap-2">
                <Loader2 className="w-3 h-3 animate-spin" /> Autofilling…
              </p>
            )}
          </div>
        )}

        {/* Step 3 — edit fields */}
        {step === 3 && template && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">{template.name}</p>
              <Badge variant="outline">{CATEGORY_LABEL[template.category]}</Badge>
            </div>
            {groupedFields.map(([group, fields]) => (
              <div key={group} className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {group}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {fields.map((f) => (
                    <div
                      key={f.key}
                      className={`space-y-1 ${f.type === 'textarea' ? 'sm:col-span-2' : ''}`}
                    >
                      <Label htmlFor={`f-${f.key}`}>
                        {f.label}
                        {f.required && <span className="text-red-500"> *</span>}
                      </Label>
                      <FieldInput field={f} value={fieldValues[f.key]} onChange={setField} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {template.attachesPage2Terms && (
              <p className="text-xs text-muted-foreground border-t pt-2">
                The shared <strong>Page 2 — Additional Terms &amp; Conditions</strong> will
                be attached to this contract.
              </p>
            )}
          </div>
        )}

        <DialogFooter className="flex sm:justify-between gap-2">
          <div>
            {step > 1 && (
              <Button type="button" variant="outline" onClick={() => setStep(step - 1)}>
                <ArrowLeft className="w-4 h-4 mr-1" /> Back
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            {step < 3 && (
              <Button
                type="button"
                onClick={() => setStep(step + 1)}
                disabled={
                  (step === 1 && !canProceedFromStep1) ||
                  (step === 2 && !canProceedFromStep2)
                }
              >
                Next <ArrowRight className="w-4 h-4 ml-1" />
              </Button>
            )}
            {step === 3 && (
              <Button type="button" onClick={handleCreate} disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creating…
                  </>
                ) : (
                  'Create contract'
                )}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
