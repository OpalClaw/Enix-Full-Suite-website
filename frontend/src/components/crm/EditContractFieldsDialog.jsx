import React, { useEffect, useMemo, useState } from 'react';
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
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

// Edit the autofilled field values of an existing template-based contract.

function FieldInput({ field, value, onChange }) {
  const common = {
    id: `ef-${field.key}`,
    value: value ?? '',
    onChange: (e) => onChange(field.key, e.target.value),
  };
  if (field.type === 'textarea') return <Textarea rows={3} {...common} />;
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
    <Input type={inputType} step={field.type === 'currency' ? '0.01' : undefined} {...common} />
  );
}

export default function EditContractFieldsDialog({ contract, open, onOpenChange }) {
  const queryClient = useQueryClient();
  const templateKey = contract?.body_content?.template_key;
  const [values, setValues] = useState({});

  useEffect(() => {
    if (open && contract?.body_content?.fields) {
      setValues({ ...contract.body_content.fields });
    }
  }, [open, contract]);

  const { data: tplResp, isLoading } = useQuery({
    queryKey: ['contract-template', templateKey],
    queryFn: () => base44.functions.invoke('getContractTemplate', { key: templateKey }),
    enabled: open && !!templateKey,
  });
  const template = tplResp?.data ?? null;

  const groupedFields = useMemo(() => {
    if (!template) return [];
    const groups = {};
    for (const f of template.fields) (groups[f.group] ||= []).push(f);
    return Object.entries(groups);
  }, [template]);

  const setField = (key, val) => setValues((prev) => ({ ...prev, [key]: val }));

  const saveMutation = useMutation({
    mutationFn: () =>
      base44.functions.invoke('updateContractFields', {
        contractId: contract.id,
        field_values: values,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contracts'] });
      toast.success('Contract updated');
      onOpenChange(false);
    },
    onError: (e) => toast.error(e?.message || 'Update failed'),
  });

  if (!templateKey) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit contract</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This contract was not created from a template, so it has no autofill
            fields to edit.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit contract fields</DialogTitle>
        </DialogHeader>
        {isLoading && (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading template…
          </p>
        )}
        {template && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">{template.name}</p>
              <Badge variant="outline">{template.category}</Badge>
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
                      <Label htmlFor={`ef-${f.key}`}>{f.label}</Label>
                      <FieldInput field={f} value={values[f.key]} onChange={setField} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…
              </>
            ) : (
              'Save changes'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
